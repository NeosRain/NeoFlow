use super::{Target, run, select};
use crate::home::Home;
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    net::{Ipv4Addr, Shutdown, TcpStream},
    process::{Child, Stdio},
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

#[derive(Default, Clone)]
pub struct Streams(Arc<Mutex<Option<Session>>>);

struct Session {
    id: String,
    video: TcpStream,
    control: TcpStream,
    child: Option<Child>,
}

impl Drop for Session {
    fn drop(&mut self) {
        // 唤醒正在等待静止画面的读请求，断开控制端让服务退出。
        let _ = self.video.shutdown(Shutdown::Both);
        let _ = self.control.shutdown(Shutdown::Both);
        if let Some(mut child) = self.child.take() {
            std::thread::spawn(move || {
                let _ = child.wait();
            });
        }
    }
}

fn io(e: std::io::Error) -> String {
    format!("投屏连接：{e}")
}

impl Streams {
    pub fn start(&self, home: &Home, target: Target, id: String) -> Result<(), String> {
        let mut current = self.0.lock().map_err(|_| "投屏状态异常")?;
        current.take();
        let path = dunce::canonicalize(&home.root)
            .map_err(io)?
            .join("tools/scrcpy-2.7/scrcpy-server");
        for part in [
            path.parent().unwrap().parent().unwrap(),
            path.parent().unwrap(),
            &path,
        ] {
            crate::registry::checked_child(part)
                .map_err(|e| e.to_string())?
                .ok_or("缺少 scrcpy 2.7 服务文件")?;
        }
        let digest = Sha256::digest(std::fs::read(&path).map_err(io)?);
        if hex::encode_upper(digest)
            != "A23C5659F36C260F105C022D27BCB3EAFFFA26070E7BAA9EDA66D01377A1ADBA"
        {
            return Err("scrcpy 2.7 服务文件校验失败".into());
        }
        let seed = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|e| e.to_string())?
            .subsec_nanos();
        let scid = format!("{seed:08x}");
        let jar = format!("/data/local/tmp/neoflow-{scid}.jar");
        let mut remove = select(target.clone())?;
        run(select(target.clone())?.arg("push").arg(path).arg(&jar))?;
        let port = run(select(target.clone())?.args([
            "forward",
            "tcp:0",
            &format!("localabstract:scrcpy_{scid}"),
        ]))?;
        let port = String::from_utf8_lossy(&port)
            .trim()
            .parse::<u16>()
            .map_err(|_| "ADB 未分配端口")?;
        let session = connect(target, id, port, &scid, &jar);
        run(remove.args(["forward", "--remove", &format!("tcp:{port}")]))?;
        *current = Some(session?);
        Ok(())
    }

    fn socket(&self, id: &str, video: bool) -> Result<TcpStream, String> {
        let current = self.0.lock().map_err(|_| "投屏状态异常")?;
        let session = current
            .as_ref()
            .filter(|s| s.id == id)
            .ok_or("投屏已结束")?;
        let stream = if video {
            &session.video
        } else {
            &session.control
        };
        stream.try_clone().map_err(io)
    }

    pub fn read(&self, id: &str) -> Result<Vec<u8>, String> {
        let mut data = vec![0; 128 * 1024];
        let n = self.socket(id, true)?.read(&mut data).map_err(io)?;
        if n == 0 {
            return Err("投屏已断开".into());
        }
        data.truncate(n);
        Ok(data)
    }

    pub fn write(&self, id: &str, data: &[u8]) -> Result<(), String> {
        self.socket(id, false)?.write_all(data).map_err(io)
    }

    pub fn stop(&self, id: &str) -> Result<(), String> {
        let mut current = self.0.lock().map_err(|_| "投屏状态异常")?;
        if current.as_ref().is_some_and(|s| s.id == id) {
            current.take();
        }
        Ok(())
    }
}

fn connect(
    target: Target,
    id: String,
    port: u16,
    scid: &str,
    jar: &str,
) -> Result<Session, String> {
    let mut child = select(target)?
        .args([
            "shell",
            &format!("CLASSPATH={jar}"),
            "app_process",
            "/",
            "com.genymobile.scrcpy.Server",
            "2.7",
            &format!("scid={scid}"),
            "tunnel_forward=true",
            "audio=false",
            "control=true",
            "video_codec=h264",
            "max_size=1152",
            "max_fps=60",
            "video_bit_rate=4000000",
            "send_device_meta=false",
            "send_codec_meta=false",
            "clipboard_autosync=false",
            "log_level=warn",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(io)?;
    let sockets = handshake(port, &mut child);
    if sockets.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    let (video, control) = sockets?;
    Ok(Session {
        id,
        video,
        control,
        child: Some(child),
    })
}

fn handshake(port: u16, child: &mut Child) -> Result<(TcpStream, TcpStream), String> {
    let addr = (Ipv4Addr::LOCALHOST, port);
    let deadline = Instant::now() + Duration::from_secs(6);
    // ADB 转发先就绪。收到 scrcpy 的首字节后才能连接第二条控制通道。
    while Instant::now() < deadline && child.try_wait().map_err(io)?.is_none() {
        let mut video = TcpStream::connect(addr).map_err(io)?;
        video
            .set_read_timeout(Some(Duration::from_secs(5)))
            .map_err(io)?;
        let mut first = [0];
        match video.read(&mut first) {
            Ok(1) if first == [0] => {
                video.set_read_timeout(None).map_err(io)?;
                let control = TcpStream::connect(addr).map_err(io)?;
                control.set_nodelay(true).map_err(io)?;
                control
                    .set_write_timeout(Some(Duration::from_secs(2)))
                    .map_err(io)?;
                return Ok((video, control));
            }
            Ok(0) => (),
            Err(e) if e.kind() == std::io::ErrorKind::ConnectionReset => (),
            _ => return Err("投屏握手失败".into()),
        }
        std::thread::sleep(Duration::from_millis(50));
    }
    Err("设备未能启动 scrcpy 2.7".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn 切换投屏后旧连接不能操作或关闭新设备() {
        // 场景：新设备已接入，迟到的读写和停止请求应失效
        let streams = Streams::default();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let socket = || TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let video = socket();
        let _peer = listener.accept().unwrap();
        let control = socket();
        let mut peer = listener.accept().unwrap().0;
        *streams.0.lock().unwrap() = Some(Session {
            id: "new".into(),
            video,
            control,
            child: None,
        });
        streams.stop("old").unwrap();
        assert!(streams.write("old", &[1]).is_err());
        assert!(streams.read("old").is_err());
        streams.write("new", &[2]).unwrap();
        let mut data = [0];
        peer.read_exact(&mut data).unwrap();
        assert_eq!(data, [2]);
        streams.stop("new").unwrap();
        assert!(streams.write("new", &[3]).is_err());
    }
}
