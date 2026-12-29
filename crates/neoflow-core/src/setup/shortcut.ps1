$dir = [Environment]::GetFolderPath('Programs')
if (!$dir) { throw '找不到当前用户的开始菜单目录' }
if ($env:AINEO_SHORTCUT -notin 'NeoFlow.lnk','aineo.lnk') { throw '未知快捷方式' }
$file = Join-Path $dir $env:AINEO_SHORTCUT
if (Test-Path -LiteralPath $file) {
    if ([IO.File]::GetAttributes($file) -band [IO.FileAttributes]::ReparsePoint) {
        throw "不能修改重定向的快捷方式：$file"
    }
    if (!$env:AINEO_VALUE) {
        $target = (New-Object -ComObject WScript.Shell).CreateShortcut($file).TargetPath
        if (!$target) { throw "无法读取快捷方式目标：$file" }
        $target
        return
    }
    if ($env:AINEO_VALUE -eq 'delete') {
        [IO.File]::Delete($file)
        return
    }
}
if (!$env:AINEO_VALUE -or $env:AINEO_VALUE -eq 'delete') { return }

$tmp = Join-Path $dir ("NeoFlow-" + [Guid]::NewGuid() + ".lnk")
try {
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($tmp)
    $link.TargetPath = $env:AINEO_VALUE
    $link.WorkingDirectory = [IO.Path]::GetDirectoryName($env:AINEO_VALUE)
    $link.Save()
    if ([IO.File]::Exists($file)) {
        [IO.File]::Replace($tmp, $file, [NullString]::Value)
    } else {
        [IO.File]::Move($tmp, $file)
    }
} finally { [IO.File]::Delete($tmp) }
