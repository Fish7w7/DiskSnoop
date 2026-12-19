//! disksnoop-engine: read-only enumeration of a folder tree.
//!
//! The parent (src/scanner/engines/native-engine.js) writes one request to
//! stdin and reads frames from stdout. The protocol is documented in
//! docs/MOTOR-NATIVO.md; PROTOCOL changes with any incompatible change.
//!
//! Folders are read in parallel and sent in the order of a depth-first walk
//! (a folder before its subfolders, in listing order), the order in which
//! the scanner consumes them. What is read ahead is limited by MAX_BUFFERED.
//! The engine lists and measures only: it knows nothing about cleanup rules.

mod win;

use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::io::{self, Read, Write};
use std::os::windows::io::{AsRawHandle, FromRawHandle};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

const PROTOCOL: u32 = 1;
const MAGIC: &[u8; 4] = b"DSEQ";
const MAX_REQUEST: usize = 8 * 1024 * 1024;
/// Bytes of finished folders waiting for the consumer.
const MAX_BUFFERED: usize = 16 * 1024 * 1024;
const LIST_BUFFER: usize = 64 * 1024;
const HEARTBEAT: Duration = Duration::from_secs(1);

const FRAME_HELLO: u32 = 1;
const FRAME_FOLDER: u32 = 2;
const FRAME_HEARTBEAT: u32 = 3;
const FRAME_END: u32 = 4;
const FRAME_FATAL: u32 = 5;

const KIND_LINK: u32 = 1;
const KIND_DIRECTORY: u32 = 2;
const KIND_FILE: u32 = 4;
const KIND_DESCENDED: u32 = 8;
const KIND_CLOUD: u32 = 16;
const KIND_REMOTE: u32 = 32;

const ENTRY_BYTES: usize = 80;
const FOLDER_HEADER: usize = 24;

/// Position in the walk: the index of each folder in its parent. Comparing
/// two positions gives the depth-first order.
type Position = Box<[u32]>;

struct Folder {
    position: Position,
    path: Vec<u16>,
}

impl PartialEq for Folder {
    fn eq(&self, other: &Self) -> bool {
        self.position == other.position
    }
}
impl Eq for Folder {}
impl PartialOrd for Folder {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for Folder {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.position.cmp(&other.position)
    }
}

struct Done {
    frame: Vec<u8>,
    children: u32,
}

struct Work {
    pending: BinaryHeap<Reverse<Folder>>,
    done: HashMap<Position, Done>,
    buffered: usize,
    /// The folder the output is waiting for: always read, even over the limit.
    wanted: Position,
}

struct Shared {
    work: Mutex<Work>,
    work_ready: Condvar,
    folder_done: Condvar,
    ignored: Vec<String>,
}

struct Request {
    threads: usize,
    root: Vec<u16>,
    ignored: Vec<String>,
}

fn lower(path: &[u16]) -> String {
    String::from_utf16_lossy(path).to_lowercase()
}

fn read_request(input: &mut impl Read) -> Result<Request, String> {
    let mut header = [0u8; 12];
    input.read_exact(&mut header).map_err(|error| format!("request header: {error}"))?;
    if &header[0..4] != MAGIC {
        return Err("request: bad magic".into());
    }
    let word = |bytes: &[u8]| u32::from_le_bytes(bytes.try_into().unwrap());
    if word(&header[4..8]) != PROTOCOL {
        return Err(format!("request: protocol {} is not supported", word(&header[4..8])));
    }
    let length = word(&header[8..12]) as usize;
    if length > MAX_REQUEST {
        return Err("request: too long".into());
    }
    let mut body = vec![0u8; length];
    input.read_exact(&mut body).map_err(|error| format!("request body: {error}"))?;
    let mut at = 0;
    let mut take = |count: usize| -> Result<&[u8], String> {
        let end = at + count;
        let slice = body.get(at..end).ok_or("request: truncated")?;
        at = end;
        Ok(slice)
    };
    let threads = word(take(4)?) as usize;
    let count = word(take(4)?) as usize;
    let mut texts = Vec::new();
    for _ in 0..count {
        let units = word(take(4)?) as usize;
        texts.push(take(units * 2)?.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect::<Vec<u16>>());
    }
    if texts.is_empty() {
        return Err("request: no folder".into());
    }
    let root = texts.remove(0);
    let drive = root.len() >= 3 && (root[0] as u8 as char).is_ascii_alphabetic() && root[0] < 128 && root[1] == b':' as u16 && root[2] == b'\\' as u16;
    if !drive {
        return Err("request: the folder must be an absolute drive path".into());
    }
    Ok(Request { threads: threads.clamp(1, 32), root, ignored: texts.iter().map(|text| lower(text)).collect() })
}

/// FILETIME to milliseconds since 1970, with the arithmetic of Node's lstat
/// (whole seconds and nanoseconds), so that both give the same Number.
fn unix_ms(filetime: i64) -> f64 {
    let ticks = filetime - 116_444_736_000_000_000;
    let seconds = ticks.div_euclid(10_000_000);
    let nanoseconds = ticks.rem_euclid(10_000_000) * 100;
    seconds as f64 * 1000.0 + nanoseconds as f64 / 1_000_000.0
}

fn child_path(parent: &[u16], name: &[u16]) -> Vec<u16> {
    let mut path = Vec::with_capacity(parent.len() + 1 + name.len());
    path.extend_from_slice(parent);
    if path.last() != Some(&(b'\\' as u16)) {
        path.push(b'\\' as u16);
    }
    path.extend_from_slice(name);
    path
}

fn read_folder(folder: &Folder, shared: &Shared, buffer: &mut [u64]) -> (Done, Vec<Folder>) {
    let mut nt_path: Vec<u16> = "\\??\\".encode_utf16().collect();
    nt_path.extend_from_slice(&folder.path);
    let (entries, error) = match win::list(&nt_path, buffer) {
        Ok(entries) => (entries, 0),
        Err(error) => (Vec::new(), if error == 0 { 31 } else { error }),
    };
    let own_start = folder.path.iter().rposition(|unit| *unit == b'\\' as u16).map_or(0, |index| index + 1);
    let own_name = &folder.path[own_start..];
    let name_units = own_name.len() + entries.iter().map(|entry| entry.name.len()).sum::<usize>();
    let payload = FOLDER_HEADER + entries.len() * ENTRY_BYTES + name_units * 2;
    let mut frame = Vec::with_capacity(8 + payload);
    for value in [payload as u32, FRAME_FOLDER, folder.position.len() as u32, error, entries.len() as u32, own_name.len() as u32, name_units as u32, 0] {
        frame.extend_from_slice(&value.to_le_bytes());
    }
    let mut children = Vec::new();
    for entry in &entries {
        let meta = &entry.meta;
        let mut kind = 0;
        if meta.error == 0 {
            kind = if meta.is_link() { KIND_LINK } else if meta.is_directory() { KIND_DIRECTORY } else { KIND_FILE };
            if meta.is_cloud() {
                kind |= KIND_CLOUD;
            }
            if meta.is_remote_content() {
                kind |= KIND_REMOTE;
            }
            // A folder whose listing is not local is not opened: that would
            // make the provider fetch it.
            if kind & KIND_DIRECTORY != 0 && kind & KIND_REMOTE == 0 {
                let path = child_path(&folder.path, &entry.name);
                if shared.ignored.is_empty() || !shared.ignored.contains(&lower(&path)) {
                    kind |= KIND_DESCENDED;
                    let mut position = Vec::with_capacity(folder.position.len() + 1);
                    position.extend_from_slice(&folder.position);
                    position.push(children.len() as u32);
                    children.push(Folder { position: position.into_boxed_slice(), path });
                }
            }
        }
        for value in [meta.size as f64, meta.allocation as f64, meta.file_id as f64, unix_ms(meta.write), unix_ms(meta.change), unix_ms(meta.creation)] {
            frame.extend_from_slice(&value.to_le_bytes());
        }
        frame.extend_from_slice(&meta.file_id.to_le_bytes());
        for value in [kind, entry.listed_attributes, meta.links, meta.error, meta.tag, entry.name.len() as u32] {
            frame.extend_from_slice(&value.to_le_bytes());
        }
    }
    for unit in own_name.iter().chain(entries.iter().flat_map(|entry| entry.name.iter())) {
        frame.extend_from_slice(&unit.to_le_bytes());
    }
    (Done { frame, children: children.len() as u32 }, children)
}

fn worker(shared: &Shared) {
    let mut buffer = vec![0u64; LIST_BUFFER / 8];
    loop {
        let folder = {
            let mut work = shared.work.lock().unwrap();
            loop {
                let allowed = match work.pending.peek() {
                    Some(Reverse(next)) => work.buffered < MAX_BUFFERED || next.position == work.wanted,
                    None => false,
                };
                if allowed {
                    break work.pending.pop().unwrap().0;
                }
                work = shared.work_ready.wait(work).unwrap();
            }
        };
        let (done, children) = read_folder(&folder, shared, &mut buffer);
        let mut work = shared.work.lock().unwrap();
        let more = children.len();
        work.pending.extend(children.into_iter().map(Reverse));
        work.buffered += done.frame.len();
        let wanted = folder.position == work.wanted;
        work.done.insert(folder.position, done);
        drop(work);
        match more {
            0 => {}
            1 => shared.work_ready.notify_one(),
            _ => shared.work_ready.notify_all(),
        }
        if wanted {
            shared.folder_done.notify_one();
        }
    }
}

fn frame(kind: u32, payload: &[u8]) -> Vec<u8> {
    let mut bytes = Vec::with_capacity(8 + payload.len());
    bytes.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    bytes.extend_from_slice(&kind.to_le_bytes());
    bytes.extend_from_slice(payload);
    bytes
}

fn run(request: Request, output: &mut impl Write) -> io::Result<()> {
    let shared = Arc::new(Shared {
        work: Mutex::new(Work {
            pending: BinaryHeap::from([Reverse(Folder { position: Box::new([]), path: request.root })]),
            done: HashMap::new(),
            buffered: 0,
            wanted: Box::new([]),
        }),
        work_ready: Condvar::new(),
        folder_done: Condvar::new(),
        ignored: request.ignored,
    });
    for _ in 0..request.threads {
        let shared = shared.clone();
        std::thread::spawn(move || worker(&shared));
    }
    let mut next: Vec<Position> = vec![Box::new([])];
    let mut folders = 0u64;
    let mut last_output = Instant::now();
    while let Some(position) = next.pop() {
        let done = {
            let mut work = shared.work.lock().unwrap();
            work.wanted = position.clone();
            let mut flushed = false;
            loop {
                if let Some(done) = work.done.remove(&position) {
                    let was_full = work.buffered >= MAX_BUFFERED;
                    work.buffered -= done.frame.len();
                    if was_full && work.buffered < MAX_BUFFERED {
                        shared.work_ready.notify_all();
                    }
                    break done;
                }
                if !flushed {
                    // About to wait: hand over what is ready, without the lock.
                    drop(work);
                    shared.work_ready.notify_all();
                    output.flush()?;
                    flushed = true;
                    work = shared.work.lock().unwrap();
                    continue;
                }
                work = shared.folder_done.wait_timeout(work, HEARTBEAT).unwrap().0;
                if last_output.elapsed() >= HEARTBEAT {
                    drop(work);
                    output.write_all(&frame(FRAME_HEARTBEAT, &folders.to_le_bytes()))?;
                    output.flush()?;
                    last_output = Instant::now();
                    work = shared.work.lock().unwrap();
                }
            }
        };
        output.write_all(&done.frame)?;
        last_output = Instant::now();
        folders += 1;
        for index in (0..done.children).rev() {
            let mut child = Vec::with_capacity(position.len() + 1);
            child.extend_from_slice(&position);
            child.push(index);
            next.push(child.into_boxed_slice());
        }
    }
    let (cpu_ms, peak_memory) = win::usage();
    let mut summary = folders.to_le_bytes().to_vec();
    summary.extend_from_slice(&cpu_ms.to_le_bytes());
    summary.extend_from_slice(&peak_memory.to_le_bytes());
    output.write_all(&frame(FRAME_END, &summary))?;
    output.flush()
}

fn main() {
    win::prepare_process();
    if std::env::args().nth(1).as_deref() == Some("--volumes") {
        for volume in win::volumes() {
            println!("{}:\t{}\t{}\t{}\t{}", volume.letter, volume.file_system, volume.total, volume.free, volume.name.replace(['\r', '\n'], " "));
        }
        return;
    }
    // The raw handle: std's stdout looks for line ends in every write.
    let stdout = unsafe { std::fs::File::from_raw_handle(io::stdout().as_raw_handle()) };
    let mut output = io::BufWriter::with_capacity(256 * 1024, stdout);
    let mut hello = PROTOCOL.to_le_bytes().to_vec();
    hello.extend_from_slice(env!("CARGO_PKG_VERSION").as_bytes());
    let mut input = io::stdin();
    let request = match read_request(&mut input) {
        Ok(request) => request,
        Err(message) => {
            let _ = output.write_all(&frame(FRAME_FATAL, message.as_bytes()));
            let _ = output.flush();
            std::process::exit(2);
        }
    };
    // Anything after the request, or the end of stdin (the parent closed it
    // or is gone), cancels: the process ends at once.
    std::thread::spawn(move || {
        let _ = io::stdin().read(&mut [0u8; 1]);
        std::process::exit(3);
    });
    let result = output.write_all(&frame(FRAME_HELLO, &hello)).and_then(|_| run(request, &mut output));
    // Workers are still waiting for work: exit without joining them.
    std::process::exit(if result.is_ok() { 0 } else { 1 });
}
