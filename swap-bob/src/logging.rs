use serde::{Deserialize, Serialize};
use std::io;
use tracing_subscriber::fmt::MakeWriter;
use typeshare::typeshare;

#[typeshare]
#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct TauriLogEvent {
    pub buffer: String,
}

#[derive(Debug, Clone)]
pub struct LogWriter<S>(S);

impl<S: Fn(TauriLogEvent)> LogWriter<S> {
    pub fn new(sink: S) -> Self {
        Self(sink)
    }
}

impl<'a, S: Fn(TauriLogEvent) + Clone + 'a> MakeWriter<'a> for LogWriter<S> {
    type Writer = LogWriter<S>;

    fn make_writer(&'a self) -> Self::Writer {
        self.clone()
    }
}

impl<S: Fn(TauriLogEvent)> io::Write for LogWriter<S> {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let buffer = String::from_utf8(buf.to_owned())
            .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;

        (self.0)(TauriLogEvent { buffer });

        Ok(buf.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}
