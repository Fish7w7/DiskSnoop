//! Windows functions used by the engine. All of them only open with
//! attribute/list access and query. There is no function here that writes,
//! renames, deletes or reads file contents; tests/engine.test.js checks the
//! import table of the executable.

use std::ffi::c_void;
use std::ptr::null_mut;
use std::sync::atomic::{AtomicBool, Ordering};

type Handle = *mut c_void;

#[repr(C)]
struct UnicodeString {
    length: u16,
    maximum_length: u16,
    buffer: *const u16,
}

#[repr(C)]
struct ObjectAttributes {
    length: u32,
    root_directory: Handle,
    object_name: *const UnicodeString,
    attributes: u32,
    security_descriptor: *const c_void,
    security_quality_of_service: *const c_void,
}

#[repr(C)]
struct IoStatusBlock {
    status: usize,
    information: usize,
}

/// FILE_STAT_INFORMATION (class 68, Windows 10 1709 or later).
#[repr(C)]
#[derive(Default)]
struct FileStatInformation {
    file_id: i64,
    creation_time: i64,
    last_access_time: i64,
    last_write_time: i64,
    change_time: i64,
    allocation_size: i64,
    end_of_file: i64,
    file_attributes: u32,
    reparse_tag: u32,
    number_of_links: u32,
    effective_access: u32,
}

/// FILE_STAT_BASIC_INFORMATION (class 77, Windows 11 24H2): the same fields
/// without the effective access, which is costly to compute.
#[repr(C)]
#[derive(Default)]
struct FileStatBasicInformation {
    file_id: i64,
    creation_time: i64,
    last_access_time: i64,
    last_write_time: i64,
    change_time: i64,
    allocation_size: i64,
    end_of_file: i64,
    file_attributes: u32,
    reparse_tag: u32,
    number_of_links: u32,
    device_type: u32,
    device_characteristics: u32,
    reserved: u32,
    volume_serial_number: i64,
    file_id_128: [u64; 2],
}

/// Set when this Windows does not have class 77.
static NO_BASIC_STAT: AtomicBool = AtomicBool::new(false);

#[link(name = "ntdll", kind = "raw-dylib")]
extern "system" {
    fn NtOpenFile(handle: *mut Handle, access: u32, attributes: *const ObjectAttributes, io: *mut IoStatusBlock, share: u32, options: u32) -> i32;
    fn NtQueryInformationByName(attributes: *const ObjectAttributes, io: *mut IoStatusBlock, info: *mut c_void, length: u32, class: i32) -> i32;
    fn NtQueryInformationFile(handle: Handle, io: *mut IoStatusBlock, info: *mut c_void, length: u32, class: i32) -> i32;
    fn RtlNtStatusToDosError(status: i32) -> u32;
    fn RtlSetProcessPlaceholderCompatibilityMode(mode: i8) -> i8;
}

#[link(name = "kernel32", kind = "raw-dylib")]
extern "system" {
    fn CloseHandle(handle: Handle) -> i32;
    fn GetFileInformationByHandleEx(handle: Handle, class: i32, info: *mut c_void, size: u32) -> i32;
    fn GetCurrentProcess() -> Handle;
    fn GetDiskFreeSpaceExW(root: *const u16, available: *mut u64, total: *mut u64, free: *mut u64) -> i32;
    fn GetDriveTypeW(root: *const u16) -> u32;
    fn GetLastError() -> u32;
    fn GetLogicalDrives() -> u32;
    fn GetProcessTimes(process: Handle, creation: *mut u64, exit: *mut u64, kernel: *mut u64, user: *mut u64) -> i32;
    fn K32GetProcessMemoryInfo(process: Handle, counters: *mut MemoryCounters, size: u32) -> i32;
    fn GetVolumeInformationW(root: *const u16, name: *mut u16, name_size: u32, serial: *mut u32, max_component: *mut u32, flags: *mut u32, file_system: *mut u16, file_system_size: u32) -> i32;
    fn SetErrorMode(mode: u32) -> u32;
}

/// PROCESS_MEMORY_COUNTERS.
#[repr(C)]
#[derive(Default)]
struct MemoryCounters {
    size: u32,
    page_faults: u32,
    peak_working_set: usize,
    others: [usize; 7],
}

const OBJ_CASE_INSENSITIVE: u32 = 0x40;
const SYNCHRONIZE: u32 = 0x0010_0000;
const FILE_LIST_DIRECTORY: u32 = 0x1;
const FILE_READ_ATTRIBUTES: u32 = 0x80;
const SHARE_ALL: u32 = 0x7;
const FILE_DIRECTORY_FILE: u32 = 0x1;
const FILE_SYNCHRONOUS_IO_NONALERT: u32 = 0x20;
const FILE_OPEN_FOR_BACKUP_INTENT: u32 = 0x4000;
const FILE_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
const FILE_STAT_INFORMATION_CLASS: i32 = 68;
const FILE_STAT_BASIC_INFORMATION_CLASS: i32 = 77;
const FILE_ID_BOTH_DIRECTORY_INFO: i32 = 10;
const FILE_ID_BOTH_DIRECTORY_RESTART_INFO: i32 = 11;
const ERROR_NO_MORE_FILES: u32 = 18;
const ERROR_ACCESS_DENIED: u32 = 5;
const ERROR_SHARING_VIOLATION: u32 = 32;

pub const ATTR_DIRECTORY: u32 = 0x10;
pub const ATTR_REPARSE: u32 = 0x400;
const ATTR_OFFLINE: u32 = 0x1000;
/// Only in folder listings: in the metadata of a file the same bit is
/// FILE_ATTRIBUTE_EA (extended attributes, common in system files).
const ATTR_RECALL_ON_OPEN: u32 = 0x0004_0000;
const ATTR_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;

const TAG_NAME_SURROGATE: u32 = 0x2000_0000;
const TAG_APPEXECLINK: u32 = 0x8000_001B;
// IO_REPARSE_TAG_CLOUD .. IO_REPARSE_TAG_CLOUD_F.
const TAG_CLOUD: u32 = 0x9000_001A;
const TAG_CLOUD_MASK: u32 = 0xFFFF_0FFF;

/// Metadata of one directory entry.
#[derive(Clone, Copy, Default)]
pub struct Meta {
    pub file_id: u64,
    pub creation: i64,
    pub write: i64,
    pub change: i64,
    pub allocation: i64,
    pub size: i64,
    pub attributes: u32,
    pub tag: u32,
    pub links: u32,
    pub error: u32,
}

impl Meta {
    /// Symbolic links, junctions, volume mount points and app execution
    /// aliases: never followed.
    pub fn is_link(&self) -> bool {
        self.attributes & ATTR_REPARSE != 0 && (self.tag & TAG_NAME_SURROGATE != 0 || self.tag == TAG_APPEXECLINK)
    }
    pub fn is_directory(&self) -> bool {
        self.attributes & ATTR_DIRECTORY != 0
    }
    /// Managed by a cloud provider, or with content that is not local.
    pub fn is_cloud(&self) -> bool {
        (self.attributes & ATTR_REPARSE != 0 && self.tag & TAG_CLOUD_MASK == TAG_CLOUD) || self.is_remote_content()
    }
    /// Content (or a folder's listing) that Windows would have to fetch.
    pub fn is_remote_content(&self) -> bool {
        self.attributes & (ATTR_OFFLINE | ATTR_RECALL_ON_OPEN | ATTR_RECALL_ON_DATA_ACCESS) != 0
    }
    fn needs_follow(&self) -> bool {
        self.attributes & ATTR_REPARSE != 0 && !self.is_link() && !self.is_cloud()
    }
}

pub struct Entry {
    pub name: Vec<u16>,
    pub meta: Meta,
    /// Attributes as the listing reports them (Node's Dirent type).
    pub listed_attributes: u32,
}

struct Owned(Handle);
impl Drop for Owned {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0) };
    }
}

pub fn prepare_process() {
    unsafe {
        // No "insert a disk" dialogs, and cloud placeholders are shown as
        // such (PHCM_EXPOSE_PLACEHOLDERS) instead of disguised as plain files.
        SetErrorMode(0x0001 | 0x8000);
        RtlSetProcessPlaceholderCompatibilityMode(2);
    }
}

pub struct Volume {
    pub letter: char,
    pub name: String,
    pub file_system: String,
    pub total: u64,
    pub free: u64,
}

/// The fixed drives that are ready (Win32_LogicalDisk, DriveType 3).
pub fn volumes() -> Vec<Volume> {
    const DRIVE_FIXED: u32 = 3;
    let text = |units: &[u16]| String::from_utf16_lossy(&units[..units.iter().position(|unit| *unit == 0).unwrap_or(units.len())]);
    let present = unsafe { GetLogicalDrives() };
    (0..26u8)
        .filter(|index| present & (1 << index) != 0)
        .filter_map(|index| {
            let root = [(b'A' + index) as u16, b':' as u16, b'\\' as u16, 0];
            let (mut name, mut file_system) = ([0u16; 261], [0u16; 261]);
            let (mut total, mut free) = (0, 0);
            let ready = unsafe {
                GetDriveTypeW(root.as_ptr()) == DRIVE_FIXED
                    && GetVolumeInformationW(root.as_ptr(), name.as_mut_ptr(), 261, null_mut(), null_mut(), null_mut(), file_system.as_mut_ptr(), 261) != 0
                    && GetDiskFreeSpaceExW(root.as_ptr(), null_mut(), &mut total, &mut free) != 0
            };
            ready.then(|| Volume { letter: (b'A' + index) as char, name: text(&name), file_system: text(&file_system), total, free })
        })
        .collect()
}

/// CPU time (ms) and peak working set (bytes) of this process.
pub fn usage() -> (f64, f64) {
    let (mut creation, mut exit, mut kernel, mut user) = (0, 0, 0, 0);
    let mut memory = MemoryCounters::default();
    let size = std::mem::size_of::<MemoryCounters>() as u32;
    memory.size = size;
    unsafe {
        GetProcessTimes(GetCurrentProcess(), &mut creation, &mut exit, &mut kernel, &mut user);
        K32GetProcessMemoryInfo(GetCurrentProcess(), &mut memory, size);
    }
    ((kernel + user) as f64 / 10_000.0, memory.peak_working_set as f64)
}

fn with_attributes<T>(root: Handle, name: &[u16], call: impl FnOnce(&ObjectAttributes) -> T) -> Option<T> {
    let bytes = name.len().checked_mul(2).filter(|size| *size <= 0xFFFE)? as u16;
    let text = UnicodeString { length: bytes, maximum_length: bytes, buffer: name.as_ptr() };
    let attributes = ObjectAttributes {
        length: std::mem::size_of::<ObjectAttributes>() as u32,
        root_directory: root,
        object_name: &text,
        attributes: OBJ_CASE_INSENSITIVE,
        security_descriptor: null_mut(),
        security_quality_of_service: null_mut(),
    };
    Some(call(&attributes))
}

fn open(root: Handle, name: &[u16], access: u32, options: u32) -> Result<Owned, u32> {
    with_attributes(root, name, |attributes| unsafe {
        let mut handle: Handle = null_mut();
        let mut io = IoStatusBlock { status: 0, information: 0 };
        let status = NtOpenFile(&mut handle, access | SYNCHRONIZE, attributes, &mut io, SHARE_ALL, options | FILE_SYNCHRONOUS_IO_NONALERT | FILE_OPEN_FOR_BACKUP_INTENT);
        if status < 0 { Err(RtlNtStatusToDosError(status)) } else { Ok(Owned(handle)) }
    })
    .unwrap_or(Err(206))
}

fn from_stat(info: &FileStatInformation) -> Meta {
    Meta {
        file_id: info.file_id as u64,
        creation: info.creation_time,
        write: info.last_write_time,
        change: info.change_time,
        allocation: info.allocation_size,
        size: info.end_of_file,
        attributes: info.file_attributes,
        tag: info.reparse_tag,
        links: info.number_of_links,
        error: 0,
    }
}

/// Stat through a handle opened with attribute access only.
fn stat_by_handle(directory: Handle, name: &[u16], options: u32) -> Result<Meta, u32> {
    let file = open(directory, name, FILE_READ_ATTRIBUTES, options)?;
    let mut info = FileStatInformation::default();
    let mut io = IoStatusBlock { status: 0, information: 0 };
    let status = unsafe {
        NtQueryInformationFile(file.0, &mut io, &mut info as *mut _ as *mut c_void, std::mem::size_of::<FileStatInformation>() as u32, FILE_STAT_INFORMATION_CLASS)
    };
    if status < 0 { Err(unsafe { RtlNtStatusToDosError(status) }) } else { Ok(from_stat(&info)) }
}

fn query_by_name<T: Default>(directory: Handle, name: &[u16], class: i32) -> Result<T, i32> {
    let mut info = T::default();
    let mut io = IoStatusBlock { status: 0, information: 0 };
    let status = with_attributes(directory, name, |attributes| unsafe {
        NtQueryInformationByName(attributes, &mut io, &mut info as *mut _ as *mut c_void, std::mem::size_of::<T>() as u32, class)
    })
    .unwrap_or(-1);
    if status < 0 { Err(status) } else { Ok(info) }
}

fn stat_basic(directory: Handle, name: &[u16]) -> Option<Meta> {
    if NO_BASIC_STAT.load(Ordering::Relaxed) {
        return None;
    }
    match query_by_name::<FileStatBasicInformation>(directory, name, FILE_STAT_BASIC_INFORMATION_CLASS) {
        Ok(info) => Some(Meta {
            file_id: info.file_id as u64,
            creation: info.creation_time,
            write: info.last_write_time,
            change: info.change_time,
            allocation: info.allocation_size,
            size: info.end_of_file,
            attributes: info.file_attributes,
            tag: info.reparse_tag,
            links: info.number_of_links,
            error: 0,
        }),
        Err(status) => {
            // STATUS_INVALID_INFO_CLASS, STATUS_INVALID_PARAMETER.
            if status == 0xC000_0003u32 as i32 || status == 0xC000_000Du32 as i32 {
                NO_BASIC_STAT.store(true, Ordering::Relaxed);
            }
            None
        }
    }
}

fn stat_by_name(directory: Handle, name: &[u16]) -> Option<Meta> {
    query_by_name::<FileStatInformation>(directory, name, FILE_STAT_INFORMATION_CLASS).ok().map(|info| from_stat(&info))
}

/// The directory listing has no link count and may be out of date for
/// hard-linked or open files, so every entry is queried by name (no handle
/// is opened; the file itself is never touched).
fn stat(directory: Handle, name: &[u16], listed: &Meta) -> Meta {
    let result = stat_basic(directory, name)
        .or_else(|| stat_by_name(directory, name))
        .map_or_else(|| stat_by_handle(directory, name, FILE_OPEN_REPARSE_POINT), Ok);
    let result = result.map(|meta| Meta {
        attributes: (meta.attributes & !ATTR_RECALL_ON_OPEN) | (listed.attributes & ATTR_RECALL_ON_OPEN),
        ..meta
    });
    match result {
        // Other reparse points (not links, not cloud files) are seen through
        // their filter, as Node's lstat does.
        Ok(meta) if meta.needs_follow() => match stat_by_handle(directory, name, 0) {
            Ok(target) => Meta { attributes: target.attributes & !ATTR_RECALL_ON_OPEN, ..target },
            Err(error) => Meta { error, ..meta },
        },
        Ok(meta) => meta,
        // The folder can be listed but the entry cannot be queried: the
        // listing is the only source. links = 0 says "unknown".
        Err(ERROR_ACCESS_DENIED | ERROR_SHARING_VIOLATION) => Meta { links: 0, ..*listed },
        Err(error) => Meta { error, ..*listed },
    }
}

fn read<const N: usize>(buffer: &[u8], at: usize) -> [u8; N] {
    buffer[at..at + N].try_into().unwrap()
}

/// Lists a folder (NT path) and reads the metadata of every entry.
pub fn list(path: &[u16], buffer: &mut [u64]) -> Result<Vec<Entry>, u32> {
    // The folder itself is never followed if it was replaced by a link after
    // its parent was read.
    let directory = open(null_mut(), path, FILE_LIST_DIRECTORY | FILE_READ_ATTRIBUTES, FILE_DIRECTORY_FILE | FILE_OPEN_REPARSE_POINT)?;
    let mut entries = Vec::new();
    let mut class = FILE_ID_BOTH_DIRECTORY_RESTART_INFO;
    let size = buffer.len() * 8;
    loop {
        let ok = unsafe { GetFileInformationByHandleEx(directory.0, class, buffer.as_mut_ptr() as *mut c_void, size as u32) };
        if ok == 0 {
            let error = unsafe { GetLastError() };
            if error == ERROR_NO_MORE_FILES {
                break;
            }
            return Err(error);
        }
        class = FILE_ID_BOTH_DIRECTORY_INFO;
        let bytes = unsafe { std::slice::from_raw_parts(buffer.as_ptr() as *const u8, size) };
        let mut at = 0;
        loop {
            let u32_at = |offset| u32::from_le_bytes(read(bytes, at + offset));
            let i64_at = |offset| i64::from_le_bytes(read(bytes, at + offset));
            let next = u32_at(0) as usize;
            let attributes = u32_at(56);
            let name_bytes = u32_at(60) as usize;
            let name: Vec<u16> = bytes[at + 104..at + 104 + name_bytes].chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
            if name != [46] && name != [46, 46] {
                let listed = Meta {
                    creation: i64_at(8),
                    write: i64_at(24),
                    change: i64_at(32),
                    size: i64_at(40),
                    allocation: i64_at(48),
                    attributes,
                    tag: if attributes & ATTR_REPARSE != 0 { u32_at(64) } else { 0 },
                    file_id: i64_at(96) as u64,
                    links: 0,
                    error: 0,
                };
                let meta = stat(directory.0, &name, &listed);
                entries.push(Entry { name, meta, listed_attributes: attributes });
            }
            if next == 0 {
                break;
            }
            at += next;
        }
    }
    Ok(entries)
}
