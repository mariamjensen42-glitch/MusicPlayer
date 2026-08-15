use std::io::{self, Read, Seek, SeekFrom};
use std::time::Duration;

use reqwest::blocking::{Client, Response};
use reqwest::header::{ACCEPT, CONTENT_LENGTH, CONTENT_RANGE, RANGE, USER_AGENT};

/// 在线音频流：把 HTTP(S) URL 包装成可定位的 `Read + Seek` 解码来源。
///
/// rodio/symphonia 的解码器要求 `Read + Seek`。本类型顺序读取走当前响应体，
/// seek 时中断旧响应并按 `Range: bytes={pos}-` 重新请求，从而支持任意跳转；
/// 请求头里带 `Range` 的 206 响应同时回报资源总长度（`Content-Range`）。
/// 在线流在 `player.rs` 播放线程中使用（阻塞式 reqwest 客户端）。
pub(crate) struct HttpStream {
    client: Client,
    url: String,
    /// 当前逻辑字节位置（相对整个资源）
    pos: u64,
    /// 资源总长度（来自 Content-Length / Content-Range；未知时为 None）
    total: Option<u64>,
    /// 当前响应体（从 pos 起的字节流）
    body: Response,
    /// 已读到当前响应体末尾
    eof: bool,
}

const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

/// 解析 `Content-Range: bytes start-end/total` 中的起始位置与总长度（total 可为 `*`）
fn parse_content_range(cr: &str) -> Option<(u64, Option<u64>)> {
    let rest = cr.trim().strip_prefix("bytes ")?;
    let (range, total) = rest.split_once('/')?;
    let (start, _end) = range.split_once('-')?;
    Some((start.parse().ok()?, total.parse().ok()))
}

impl HttpStream {
    /// 打开在线音频流。首次请求不带 Range，优先拿到全量 200 响应与 Content-Length。
    pub(crate) fn open(url: &str) -> io::Result<Self> {
        if !url.starts_with("http://") && !url.starts_with("https://") {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                format!("不支持的在线地址：{url}"),
            ));
        }
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(10))
            // 总超时兜底（覆盖连接 + 响应体），防止坏连接卡死播放线程
            .timeout(Duration::from_secs(300))
            .build()
            .map_err(|e| io::Error::other(format!("HTTP 客户端初始化失败：{e}")))?;
        let body = client
            .get(url)
            .header(USER_AGENT, UA)
            .header(ACCEPT, "audio/*,application/octet-stream")
            .send()
            .map_err(|e| io::Error::other(format!("请求音频流失败：{e}")))?;
        if !body.status().is_success() {
            return Err(io::Error::other(format!(
                "音频流返回 HTTP {}",
                body.status()
            )));
        }
        let total = body
            .headers()
            .get(CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.parse().ok());
        Ok(Self {
            client,
            url: url.to_string(),
            pos: 0,
            total,
            body,
            eof: false,
        })
    }

    /// 从 `target` 字节起重新发起请求，并让读取位置与响应体对齐。
    fn reopen_at(&mut self, target: u64) -> io::Result<()> {
        let resp = self
            .client
            .get(&self.url)
            .header(USER_AGENT, UA)
            .header(RANGE, format!("bytes={target}-"))
            .send()
            .map_err(|e| io::Error::other(format!("音频流 seek 请求失败：{e}")))?;
        if resp.status().as_u16() != 206 && !resp.status().is_success() {
            return Err(io::Error::other(format!(
                "音频流 seek 返回 HTTP {}",
                resp.status()
            )));
        }
        let mut body = resp;
        // 优先采用 Content-Range 中的真实起始位置与总长度（服务器可能截断起点）
        if let Some(cr) = body
            .headers()
            .get(CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
        {
            if let Some((start, total)) = parse_content_range(cr) {
                self.pos = start;
                self.total = total;
                self.body = body;
                self.eof = false;
                return Ok(());
            }
        }
        // 服务器忽略 Range（返回全量 200）：丢弃目标位置之前的字节以对齐逻辑位置
        io::copy(&mut (&mut body).take(target), &mut io::sink())?;
        self.pos = target;
        self.body = body;
        self.eof = false;
        Ok(())
    }
}

impl Read for HttpStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.eof {
            return Ok(0);
        }
        match self.body.read(buf) {
            Ok(0) => {
                self.eof = true;
                Ok(0)
            }
            Ok(n) => {
                self.pos += n as u64;
                Ok(n)
            }
            Err(e) => Err(e),
        }
    }
}

impl Seek for HttpStream {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        let target = match from {
            SeekFrom::Start(p) => p as i64,
            SeekFrom::Current(delta) => self.pos as i64 + delta,
            SeekFrom::End(n) => self.total.map(|t| t as i64 + n).ok_or_else(|| {
                io::Error::new(io::ErrorKind::Unsupported, "资源总长度未知，无法从末尾定位")
            })?,
        };
        if target < 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "seek 位置不能为负",
            ));
        }
        let target = target as u64;
        if target == self.pos {
            return Ok(target);
        }
        self.reopen_at(target)?;
        Ok(self.pos)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use std::net::TcpListener;
    use std::thread;

    /// 启动一个支持 Range 的本地字节服务器，返回其 URL。载荷为 0..=255 循环字节。
    fn start_server(len: usize) -> String {
        let payload: Vec<u8> = (0..len).map(|i| (i % 256) as u8).collect();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let payload = payload.clone();
                thread::spawn(move || {
                    // 循环处理同一连接上的多个请求（reqwest 连接复用）
                    loop {
                        // 收集请求头直到空行
                        let mut req_buf = Vec::new();
                        let mut tmp = [0u8; 512];
                        loop {
                            match stream.read(&mut tmp) {
                                Ok(0) | Err(_) => return,
                                Ok(n) => {
                                    req_buf.extend_from_slice(&tmp[..n]);
                                    if req_buf.windows(4).any(|w| w == b"\r\n\r\n") {
                                        break;
                                    }
                                }
                            }
                        }
                        let req = String::from_utf8_lossy(&req_buf);
                        let range = req
                            .lines()
                            .find(|l| l.to_ascii_lowercase().starts_with("range:"));
                        let (status, extra_headers, body) = match range {
                            Some(r) => {
                                let spec = r
                                    .trim()
                                    .split_ascii_whitespace()
                                    .nth(1)
                                    .unwrap_or("bytes=0-")
                                    .trim_start_matches("bytes=");
                                let start: u64 = spec.trim_end_matches('-').parse().unwrap_or(0);
                                let start = start.min(payload.len() as u64);
                                let end = payload.len() as u64 - 1;
                                let slice = &payload[start as usize..];
                                (
                                    "HTTP/1.1 206 Partial Content\r\n",
                                    format!(
                                        "Content-Range: bytes {start}-{end}/{}\r\nContent-Length: {}\r\n",
                                        payload.len(),
                                        slice.len()
                                    ),
                                    slice,
                                )
                            }
                            None => (
                                "HTTP/1.1 200 OK\r\n",
                                format!("Content-Length: {}\r\n", payload.len()),
                                payload.as_slice(),
                            ),
                        };
                        let resp = format!(
                            "{status}Content-Type: application/octet-stream\r\n{extra_headers}\r\n"
                        );
                        if stream.write_all(resp.as_bytes()).is_err() {
                            return;
                        }
                        if stream.write_all(body).is_err() {
                            return;
                        }
                        // 回到外层循环读取下一个请求（reqwest 复用连接）；
                        // 客户端关闭连接时 read 返回 0/错误 → 结束该连接
                    }
                });
            }
        });
        format!("http://{addr}/song.mp3")
    }

    fn open(url: &str) -> HttpStream {
        HttpStream::open(url).expect("open should succeed")
    }

    fn read_n(s: &mut HttpStream, n: usize) -> Vec<u8> {
        let mut out = Vec::with_capacity(n);
        let mut buf = [0u8; 64];
        let mut remain = n;
        while remain > 0 {
            let r = s.read(&mut buf[..remain.min(64)]).unwrap();
            assert!(r > 0, "unexpected EOF, wanted {n} bytes");
            out.extend_from_slice(&buf[..r]);
            remain -= r;
        }
        out
    }

    #[test]
    fn reads_stream_from_start() {
        let url = start_server(3000);
        let mut s = open(&url);
        let mut all = Vec::new();
        let mut buf = [0u8; 128];
        loop {
            let n = s.read(&mut buf).unwrap();
            if n == 0 {
                break;
            }
            all.extend_from_slice(&buf[..n]);
        }
        assert_eq!(all.len(), 3000);
        assert_eq!(all, (0..3000).map(|i| (i % 256) as u8).collect::<Vec<_>>());
    }

    #[test]
    fn seek_reissues_range_request() {
        let url = start_server(5000);
        let mut s = open(&url);
        assert_eq!(
            read_n(&mut s, 100),
            (0..100).map(|i| i as u8).collect::<Vec<_>>()
        );

        // 向前跳：重新请求 Range: bytes=500-
        let pos = s.seek(SeekFrom::Start(500)).unwrap();
        assert_eq!(pos, 500);
        assert_eq!(
            read_n(&mut s, 100),
            (500..600).map(|i| (i % 256) as u8).collect::<Vec<_>>()
        );

        // 相对跳转
        let pos = s.seek(SeekFrom::Current(100)).unwrap();
        assert_eq!(pos, 700);
        assert_eq!(
            read_n(&mut s, 10),
            (700..710).map(|i| (i % 256) as u8).collect::<Vec<_>>()
        );

        // 跳回起点
        let pos = s.seek(SeekFrom::Start(0)).unwrap();
        assert_eq!(pos, 0);
        assert_eq!(
            read_n(&mut s, 10),
            (0..10).map(|i| i as u8).collect::<Vec<_>>()
        );
    }

    #[test]
    fn seek_from_end_uses_known_total() {
        let url = start_server(1000);
        let mut s = open(&url);
        let pos = s.seek(SeekFrom::End(-50)).unwrap();
        assert_eq!(pos, 950);
        assert_eq!(
            read_n(&mut s, 50),
            (950..1000).map(|i| (i % 256) as u8).collect::<Vec<_>>()
        );
    }

    #[test]
    fn seek_past_end_reads_eof() {
        let url = start_server(800);
        let mut s = open(&url);
        s.seek(SeekFrom::Start(800)).unwrap();
        let mut buf = [0u8; 16];
        assert_eq!(s.read(&mut buf).unwrap(), 0);
    }

    #[test]
    fn negative_seek_is_rejected() {
        let url = start_server(100);
        let mut s = open(&url);
        assert!(s.seek(SeekFrom::Start(0)).is_ok());
        assert!(s.seek(SeekFrom::Current(-5)).is_err());
    }

    #[test]
    fn non_http_url_is_rejected() {
        assert!(HttpStream::open("file:///C:/tmp/a.mp3").is_err());
    }
}
