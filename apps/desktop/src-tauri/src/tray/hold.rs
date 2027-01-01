/// Windows 在菜单关闭后才投递 WM_COMMAND。只在下一次打开时交付待换的菜单。
pub(super) struct Hold<T> {
    open: usize,
    pending: Option<T>,
}

impl<T> Default for Hold<T> {
    fn default() -> Self {
        Self {
            open: 0,
            pending: None,
        }
    }
}

impl<T> Hold<T> {
    pub(super) fn open(&mut self) -> Option<T> {
        self.open += 1;
        if self.open == 1 {
            self.pending.take()
        } else {
            None
        }
    }

    pub(super) fn offer(&mut self, value: T) {
        self.pending = Some(value);
    }

    pub(super) fn close(&mut self) {
        self.open = self.open.saturating_sub(1);
    }
}

#[cfg(test)]
mod tests {
    use super::Hold;

    #[test]
    fn 退出点击投递前刷新仍保留原生命令() {
        // 场景：点退出后 Windows 尚未投递原编号，菜单关闭和后台刷新都应把换绑留到下次打开（issue #030）
        let mut hold = Hold::default();
        hold.offer(1001);
        assert_eq!(hold.open(), Some(1001));
        hold.offer(1003);
        hold.close();
        hold.offer(1005);
        assert_eq!(hold.open(), Some(1005));
        hold.close();
        assert_eq!(hold.open(), None);
    }

    #[test]
    fn 菜单开着时刷新留到关上再换() {
        // 场景：菜单开着时刷新完成，关上后的下一次打开才替换（issue #020、#030）
        let mut hold = Hold::default();
        hold.open();
        hold.offer("新菜单");
        hold.close();
        assert_eq!(hold.open(), Some("新菜单"));
    }

    #[test]
    fn 开着期间多次刷新只留最后一次() {
        // 场景：菜单开着时连续刷新，重新打开只取最后一份（issue #020、#030）
        let mut hold = Hold::default();
        hold.open();
        hold.offer("第一份");
        hold.offer("第二份");
        hold.close();
        assert_eq!(hold.open(), Some("第二份"));
    }

    #[test]
    fn 菜单关着时刷新留到下次打开() {
        // 场景：菜单关着时刷新完成，下一次打开取新菜单（issue #020、#030）
        let mut hold = Hold::default();
        hold.offer("新菜单");
        assert_eq!(hold.open(), Some("新菜单"));
    }

    #[test]
    fn 没有新内容时关上不替换() {
        // 场景：没有刷新时反复开关菜单，继续使用已绑定的菜单（issue #020）
        let mut hold = Hold::<&str>::default();
        assert_eq!(hold.open(), None);
        hold.close();
        assert_eq!(hold.open(), None);
    }

    #[test]
    fn 上次关闭的收尾不放行再次打开的菜单() {
        // 场景：菜单重入时内层不替换，全部关上后再打开才取新内容（issue #020、#030）
        let mut hold = Hold::default();
        hold.open();
        hold.offer("新菜单");
        assert_eq!(hold.open(), None);
        hold.close();
        assert_eq!(hold.open(), None);
        hold.close();
        hold.close();
        assert_eq!(hold.open(), Some("新菜单"));
    }
}
