/**
 * Portable `.tar.gz` packing for a brain directory.
 *
 * A brain is a directory of plain files, and the honest way to move one
 * between machines is a single archive file. `tar` is the lingua franca of
 * that format, but shelling out to it would make the plugin depend on a
 * program that may be missing on the target machine, and would put the
 * format behind a process boundary that cannot be tested in isolation. So
 * the format lives here, on Node built-ins only: `node:zlib` for the gzip
 * layer, `node:fs` for the disk, `node:path` for the path arithmetic.
 *
 * The archive is a POSIX ustar stream — 512-byte headers, octal numeric
 * fields, two zero blocks at the end — because GNU tar and BSD tar both read
 * it without complaint. A path too long for the ustar `name`/`prefix` pair
 * is carried by a PAX extended header, which every tar since 2004 knows how
 * to read.
 */
import { Buffer } from 'node:buffer'
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import type { Stats } from 'node:fs'
import { isAbsolute, join, resolve, sep } from 'node:path'
import { gunzipSync, gzipSync } from 'node:zlib'

/**
 * One member of an archive.
 *
 * The shape is deliberately flat: a path, some bytes, and the three bits of
 * metadata that a directory copy has to preserve. Anything richer (owners,
 * xattrs, device numbers) would be data a brain does not have.
 */
export interface ArchiveEntry {
  /** Path inside the archive, always POSIX-style, relative, no leading "./". */
  path: string
  /** File content. Empty for directory entries. */
  data: Buffer
  /** Unix mode bits. Default 0o644 for files, 0o755 for directories. */
  mode?: number
  /** Modification time in seconds. Default 0. */
  mtime?: number
  /** True for directory entries. */
  directory?: boolean
  /** For symlink entries: the link target. */
  linkTarget?: string
}

/** Size of one tar block. Everything in a tar file is a multiple of this. */
const BLOCK_SIZE = 512

/** Byte offsets and widths of the ustar header fields. */
const OFFSET_NAME = 0
const OFFSET_MODE = 100
const OFFSET_UID = 108
const OFFSET_GID = 116
const OFFSET_SIZE = 124
const OFFSET_MTIME = 136
const OFFSET_CHECKSUM = 148
const OFFSET_TYPEFLAG = 156
const OFFSET_LINKNAME = 157
const OFFSET_MAGIC = 257
const OFFSET_VERSION = 263
const OFFSET_PREFIX = 345

const SIZE_NAME = 100
const SIZE_MODE = 8
const SIZE_UID = 8
const SIZE_GID = 8
const SIZE_SIZE = 12
const SIZE_MTIME = 12
const SIZE_CHECKSUM = 8
const SIZE_LINKNAME = 100
const SIZE_PREFIX = 155

/** Mode used for a regular file when the caller does not say. */
const DEFAULT_FILE_MODE = 0o644
/** Mode used for a directory when the caller does not say. */
const DEFAULT_DIRECTORY_MODE = 0o755
/** Mode used for a symlink when the caller does not say. */
const DEFAULT_LINK_MODE = 0o777

/**
 * Build a gzip-compressed tar archive from a list of entries.
 *
 * The entries are written in the order they are given: the order is part of
 * the archive, not an accident of how the caller happened to collect them.
 * Timestamps default to 0 so that the same input always produces the same
 * bytes — an archive that changes on every run cannot be compared with
 * anything.
 */
export function createTarGz(entries: ArchiveEntry[]): Buffer {
  const chunks: Buffer[] = []
  let paxCounter = 0

  for (const entry of entries) {
    const path = normalizeArchivePath(entry.path)
    if (path === '') throw new Error('archive entry path must not be empty')

    const isDirectory = entry.directory === true
    const isLink = !isDirectory && typeof entry.linkTarget === 'string'
    const typeflag = isDirectory ? '5' : isLink ? '2' : '0'
    const data = isDirectory || isLink ? Buffer.alloc(0) : (entry.data ?? Buffer.alloc(0))
    const mode = entry.mode ?? (isDirectory ? DEFAULT_DIRECTORY_MODE : isLink ? DEFAULT_LINK_MODE : DEFAULT_FILE_MODE)
    const mtime = entry.mtime ?? 0
    const linkTarget = isLink ? Buffer.from(entry.linkTarget ?? '', 'utf8') : Buffer.alloc(0)

    const headerPath = splitHeaderPath(path, isDirectory)
    if (!headerPath) {
      // The path does not fit into `name` + `prefix`: a PAX extended header
      // carries the real path, and the ustar header keeps a truncated copy
      // so that tools which ignore PAX still see something sensible.
      const payload = Buffer.from(paxRecord('path', path), 'utf8')
      chunks.push(
        buildHeader({
          name: Buffer.from(`PaxHeaders/${paxCounter}`, 'utf8'),
          prefix: Buffer.alloc(0),
          mode: DEFAULT_FILE_MODE,
          size: payload.length,
          mtime: 0,
          typeflag: 'x',
          linkname: Buffer.alloc(0),
        }),
        payload,
        padding(payload.length),
      )
      paxCounter += 1
      chunks.push(
        buildHeader({
          // The ustar name is only a fallback for readers that ignore PAX;
          // it is cut on a character boundary by `writeField`.
          name: Buffer.from(path, 'utf8'),
          prefix: Buffer.alloc(0),
          mode,
          size: data.length,
          mtime,
          typeflag,
          linkname: linkTarget,
        }),
      )
    } else {
      chunks.push(
        buildHeader({
          name: headerPath.name,
          prefix: headerPath.prefix,
          mode,
          size: data.length,
          mtime,
          typeflag,
          linkname: linkTarget,
        }),
      )
    }
    if (data.length > 0) {
      chunks.push(data, padding(data.length))
    }
  }

  // Two zero blocks mark the end of the archive; one is not enough for some
  // readers, and tar complains about a truncated file.
  chunks.push(Buffer.alloc(BLOCK_SIZE * 2))
  return gzipSync(Buffer.concat(chunks))
}

/**
 * Read a gzip-compressed tar archive back into entries.
 *
 * The reader understands the formats a real tar can produce, not only the
 * one this module writes: ustar `name`/`prefix` splitting, GNU long-name
 * entries, and PAX extended headers with their `path`, `size` and `mtime`
 * overrides. Entries come back in archive order.
 */
export function readTarGz(archive: Buffer): ArchiveEntry[] {
  const tar = decompress(archive)
  const entries: ArchiveEntry[] = []
  let offset = 0
  let pending: PendingAttributes = {}
  let global: PendingAttributes = {}
  let ended = false

  while (offset + BLOCK_SIZE <= tar.length) {
    const header = tar.subarray(offset, offset + BLOCK_SIZE)
    if (isZeroBlock(header)) {
      ended = true
      break
    }
    verifyChecksum(header)
    offset += BLOCK_SIZE

    const typeflag = header[OFFSET_TYPEFLAG] === 0 ? '0' : String.fromCharCode(header[OFFSET_TYPEFLAG]!)
    const headerSize = readOctal(header, OFFSET_SIZE, SIZE_SIZE)
    const headerMode = readOctal(header, OFFSET_MODE, SIZE_MODE)
    const headerMtime = readOctal(header, OFFSET_MTIME, SIZE_MTIME)
    const name = readField(header, OFFSET_NAME, SIZE_NAME)
    const prefix = readField(header, OFFSET_PREFIX, SIZE_PREFIX)
    const linkname = readField(header, OFFSET_LINKNAME, SIZE_LINKNAME)

    if (typeflag === 'L' || typeflag === 'K') {
      // GNU long name / long link: the payload names the *next* entry.
      const payload = takeData(tar, offset, headerSize)
      offset += paddedSize(headerSize)
      const value = payload.toString('utf8').replace(/\0+$/, '')
      if (typeflag === 'L') pending.path = value
      else pending.linkTarget = value
      continue
    }

    if (typeflag === 'x' || typeflag === 'g') {
      // PAX extended header: `x` applies to the next entry, `g` to every
      // entry that follows it.
      const payload = takeData(tar, offset, headerSize)
      offset += paddedSize(headerSize)
      const attributes = parsePaxAttributes(payload)
      if (typeflag === 'g') global = { ...global, ...attributes }
      else pending = { ...pending, ...attributes }
      continue
    }

    if (typeflag !== '0' && typeflag !== '5' && typeflag !== '2' && typeflag !== '1') {
      throw new Error(`unsupported tar entry type "${typeflag}"`)
    }

    const size = pending.size ?? global.size ?? headerSize
    const data = takeData(tar, offset, size)
    offset += paddedSize(size)

    const rawPath = pending.path ?? global.path ?? (prefix ? `${prefix}/${name}` : name)
    const linkTarget = pending.linkTarget ?? global.linkTarget ?? (linkname === '' ? undefined : linkname)
    const mode = pending.mode ?? global.mode ?? headerMode
    const mtime = pending.mtime ?? global.mtime ?? headerMtime
    const directory = typeflag === '5'
    const link = typeflag === '2' || typeflag === '1'

    const storedMode = mode & 0o7777
    entries.push({
      path: normalizeArchivePath(rawPath),
      data: link || directory ? Buffer.alloc(0) : data,
      mode: storedMode === 0 ? (directory ? DEFAULT_DIRECTORY_MODE : DEFAULT_FILE_MODE) : storedMode,
      mtime,
      directory,
      ...(link ? { linkTarget: linkTarget ?? '' } : {}),
    })
    pending = {}
  }

  // A tar file that stops without its zero blocks is a cut-off file, not an
  // empty archive: saying so is the difference between "there was nothing
  // here" and "half of it is missing".
  if (!ended) throw new Error('tar archive is truncated: no end-of-archive marker')

  return entries
}

/**
 * Extract a gzip-compressed tar archive into a directory.
 *
 * The archive is treated as hostile input: a member whose path leaves the
 * target directory is refused, and a member that would be written *through*
 * a symlink is refused too, because writing through a symlink is how an
 * archive turns "extract this" into "write anywhere on this disk".
 *
 * Returns the relative paths that were written, POSIX-style, in the order
 * they were written.
 */
export function extractTarGz(archive: Buffer, targetDir: string, options?: { strip?: number }): string[] {
  const entries = readTarGz(archive)
  const strip = options?.strip ?? 0
  if (!Number.isInteger(strip) || strip < 0) throw new Error(`invalid strip value: ${strip}`)

  const root = resolve(targetDir)
  mkdirSync(root, { recursive: true })

  const written: string[] = []
  // Directory modes are applied at the very end: a directory that is meant
  // to be read-only must not block the writes that still have to happen
  // inside it.
  const directories: { path: string; mode: number; depth: number }[] = []

  for (const entry of entries) {
    const relativePath = safeRelativePath(entry.path, strip)
    if (relativePath === undefined) continue

    const destination = resolve(root, relativePath)
    if (destination !== root && !destination.startsWith(root + sep)) {
      throw new Error(`refusing to extract "${entry.path}": it escapes the target directory`)
    }

    ensureParentDirectories(root, relativePath)

    if (entry.directory === true) {
      makeDirectory(destination)
      directories.push({
        path: destination,
        mode: entry.mode ?? DEFAULT_DIRECTORY_MODE,
        depth: relativePath.split('/').length,
      })
      written.push(relativePath)
      continue
    }

    if (typeof entry.linkTarget === 'string') {
      const existing = lstatSafe(destination)
      if (existing) {
        if (!existing.isSymbolicLink()) {
          throw new Error(`refusing to replace "${relativePath}" with a symlink`)
        }
        unlinkSync(destination)
      }
      symlinkSync(entry.linkTarget, destination)
      written.push(relativePath)
      continue
    }

    const existing = lstatSafe(destination)
    if (existing?.isSymbolicLink()) unlinkSync(destination)
    writeFileSync(destination, entry.data)
    chmodSync(destination, (entry.mode ?? DEFAULT_FILE_MODE) & 0o777)
    written.push(relativePath)
  }

  // Deepest first, so that a read-only parent is only locked down after its
  // children have had their own mode applied.
  directories.sort((left, right) => right.depth - left.depth)
  for (const directory of directories) {
    chmodSync(directory.path, directory.mode & 0o777)
  }

  return written
}

/**
 * Pack a whole directory into a gzip-compressed tar archive.
 *
 * The archive holds the *contents* of the directory, not the directory
 * itself: unpacking it into an empty folder gives back the same tree. Dot
 * files are included — a brain keeps `.git` and `.rules` next to its cards,
 * and an archive that quietly drops the dot files is not a copy.
 *
 * Symlinks are stored as symlinks. Following them would copy whatever they
 * point at, which for a brain directory means copying a whole other
 * repository, and for a link that points at an ancestor means copying
 * forever.
 *
 * A directory that does not exist packs to an empty archive rather than
 * throwing: "there is nothing here yet" is a normal state for a brain.
 */
export function tarGzDirectory(
  root: string,
  options?: { filter?: (relativePath: string) => boolean },
): Buffer {
  const entries: ArchiveEntry[] = []
  const rootStat = lstatSafe(root)
  if (!rootStat) return createTarGz([])
  if (!rootStat.isDirectory()) throw new Error(`"${root}" is not a directory`)

  collectEntries(root, '', entries, options?.filter)
  // Sorting by path makes the archive independent of the order the file
  // system happened to hand the names over in.
  entries.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0))
  return createTarGz(entries)
}

/** Attributes that a PAX extended header can carry over to an entry. */
interface PendingAttributes {
  path?: string
  linkTarget?: string
  size?: number
  mtime?: number
  mode?: number
}

/**
 * Put a path into the shape the archive uses.
 *
 * "./" prefixes and empty segments are noise, but a leading slash is kept:
 * it is what makes an absolute path recognisable as one, and the extractor
 * has to be able to refuse it.
 */
function normalizeArchivePath(value: string): string {
  const absolute = value.startsWith('/')
  const parts = value.split('/').filter((part) => part !== '' && part !== '.')
  const joined = parts.join('/')
  return absolute ? `/${joined}` : joined
}

/**
 * Split a path into the ustar `name` and `prefix` fields.
 *
 * The natural split — file name in `name`, directory part in `prefix` — is
 * tried first because that is what every tar implementation writes. When it
 * does not fit, earlier separators are tried: a path is only unusable when
 * no separator leaves a name of at most 100 bytes and a prefix of at most
 * 155, and only then does the entry need a PAX header.
 */
function splitHeaderPath(
  path: string,
  isDirectory: boolean,
): { name: Buffer; prefix: Buffer } | undefined {
  const raw = Buffer.from(path, 'utf8')
  const suffix = isDirectory ? Buffer.from('/', 'utf8') : Buffer.alloc(0)

  if (raw.length + suffix.length <= SIZE_NAME) {
    return { name: Buffer.concat([raw, suffix]), prefix: Buffer.alloc(0) }
  }

  for (let index = raw.length - 1; index >= 0; index -= 1) {
    if (raw[index] !== 0x2f) continue
    const prefix = raw.subarray(0, index)
    const name = raw.subarray(index + 1)
    if (name.length === 0 || name.length > SIZE_NAME) continue
    if (prefix.length === 0 || prefix.length > SIZE_PREFIX) continue
    const full = Buffer.concat([name, suffix])
    if (full.length > SIZE_NAME) continue
    return { name: full, prefix }
  }

  return undefined
}

/**
 * Build one ustar header block.
 */
function buildHeader(fields: {
  name: Buffer
  prefix: Buffer
  mode: number
  size: number
  mtime: number
  typeflag: string
  linkname: Buffer
}): Buffer {
  const block = Buffer.alloc(BLOCK_SIZE)
  writeField(block, fields.name, OFFSET_NAME, SIZE_NAME)
  writeField(block, fields.prefix, OFFSET_PREFIX, SIZE_PREFIX)
  writeOctal(block, OFFSET_MODE, SIZE_MODE, fields.mode)
  writeOctal(block, OFFSET_UID, SIZE_UID, 0)
  writeOctal(block, OFFSET_GID, SIZE_GID, 0)
  writeOctal(block, OFFSET_SIZE, SIZE_SIZE, fields.size)
  writeOctal(block, OFFSET_MTIME, SIZE_MTIME, fields.mtime)
  block[OFFSET_TYPEFLAG] = fields.typeflag.charCodeAt(0)
  writeField(block, fields.linkname, OFFSET_LINKNAME, SIZE_LINKNAME)
  block.write('ustar\0', OFFSET_MAGIC, 'latin1')
  block.write('00', OFFSET_VERSION, 'latin1')
  writeChecksum(block)
  return block
}

/**
 * Copy a name into a fixed-width header field.
 *
 * The cut is made on a UTF-8 boundary: a name field cut in the middle of a
 * multi-byte character would put invalid UTF-8 in the header, and every
 * reader would then have to guess what the file was called.
 */
function writeField(block: Buffer, value: Buffer, offset: number, size: number): void {
  let end = Math.min(value.length, size)
  while (end > 0 && end < value.length && (value[end]! & 0xc0) === 0x80) end -= 1
  value.copy(block, offset, 0, end)
}

/**
 * Write a number as an octal string, the way tar expects it.
 *
 * The digits are zero-padded and the field ends with a NUL: the padding is
 * not optional, because a short number would otherwise be read as the
 * beginning of the next field.
 */
function writeOctal(block: Buffer, offset: number, size: number, value: number): void {
  const digits = size - 1
  const text = Math.max(0, Math.trunc(value)).toString(8).padStart(digits, '0')
  block.write(text.slice(-digits), offset, digits, 'ascii')
  block[offset + digits] = 0
}

/**
 * Write the header checksum.
 *
 * The sum counts the checksum field itself as spaces, and the result is
 * written as six octal digits, a NUL and a space — the layout every tar
 * reads.
 */
function writeChecksum(block: Buffer): void {
  let sum = 0
  for (let index = 0; index < BLOCK_SIZE; index += 1) {
    const byte =
      index >= OFFSET_CHECKSUM && index < OFFSET_CHECKSUM + SIZE_CHECKSUM ? 0x20 : block[index]!
    sum += byte
  }
  const digits = sum.toString(8).padStart(6, '0').slice(-6)
  block.write(`${digits}\0 `, OFFSET_CHECKSUM, 'latin1')
}

/**
 * Read an octal number out of a header field.
 */
function readOctal(block: Buffer, offset: number, size: number): number {
  let value = 0
  let seen = false
  for (let index = offset; index < offset + size; index += 1) {
    const byte = block[index]!
    if (byte === 0 || byte === 0x20) {
      if (seen) break
      continue
    }
    if (byte < 0x30 || byte > 0x37) break
    value = value * 8 + (byte - 0x30)
    seen = true
  }
  return value
}

/**
 * Read a name out of a header field.
 */
function readField(block: Buffer, offset: number, size: number): string {
  const end = offset + size
  const nul = block.indexOf(0, offset)
  if (nul >= 0 && nul < end) return block.toString('utf8', offset, nul)
  return block.toString('utf8', offset, end).replace(/ +$/, '')
}

/**
 * Check that a header block is the end-of-archive marker.
 */
function isZeroBlock(block: Buffer): boolean {
  for (let index = 0; index < block.length; index += 1) {
    if (block[index] !== 0) return false
  }
  return true
}

/**
 * Refuse a header whose checksum does not add up.
 *
 * A wrong checksum means the archive is damaged, and extracting half of a
 * damaged archive is worse than refusing to extract it at all.
 */
function verifyChecksum(header: Buffer): void {
  const stored = readOctal(header, OFFSET_CHECKSUM, SIZE_CHECKSUM)
  let unsigned = 0
  let signed = 0
  for (let index = 0; index < BLOCK_SIZE; index += 1) {
    const byte =
      index >= OFFSET_CHECKSUM && index < OFFSET_CHECKSUM + SIZE_CHECKSUM ? 0x20 : header[index]!
    unsigned += byte
    signed += byte > 127 ? byte - 256 : byte
  }
  if (stored !== unsigned && stored !== signed) {
    throw new Error(`tar header checksum mismatch: expected ${unsigned}, found ${stored}`)
  }
}

/**
 * Read the payload of an entry, refusing to read past the end of the file.
 */
function takeData(tar: Buffer, offset: number, size: number): Buffer {
  if (size < 0 || offset + size > tar.length) {
    throw new Error('tar archive is truncated')
  }
  return Buffer.from(tar.subarray(offset, offset + size))
}

/**
 * The number of bytes an entry of this size occupies, padding included.
 */
function paddedSize(size: number): number {
  return Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE
}

/**
 * The zero padding that follows an entry's payload.
 */
function padding(size: number): Buffer {
  const length = paddedSize(size) - size
  return length > 0 ? Buffer.alloc(length) : Buffer.alloc(0)
}

/**
 * Build one PAX extended header record.
 *
 * The length that opens the record counts the length field itself, so the
 * number of digits has to be taken into account while computing it.
 */
function paxRecord(keyword: string, value: string): string {
  const body = `${keyword}=${value}\n`
  let length = Buffer.byteLength(body) + 2
  for (;;) {
    const total = Buffer.byteLength(`${length} ${body}`)
    if (total === length) break
    length = total
  }
  return `${length} ${body}`
}

/**
 * Parse the records of a PAX extended header.
 */
function parsePaxAttributes(payload: Buffer): PendingAttributes {
  const attributes: PendingAttributes = {}
  const text = payload.toString('utf8')
  let rest = text

  while (rest.length > 0) {
    const space = rest.indexOf(' ')
    if (space <= 0) break
    const length = Number.parseInt(rest.slice(0, space), 10)
    if (!Number.isFinite(length) || length <= space + 1) break
    const record = rest.slice(0, length)
    rest = rest.slice(length)

    const equals = record.indexOf('=', space)
    if (equals < 0) continue
    const keyword = record.slice(space + 1, equals)
    const value = record.slice(equals + 1).replace(/\n$/, '')

    if (keyword === 'path') attributes.path = value
    else if (keyword === 'linkpath') attributes.linkTarget = value
    else if (keyword === 'size') {
      const size = Number.parseInt(value, 10)
      if (Number.isFinite(size)) attributes.size = size
    } else if (keyword === 'mtime') {
      const mtime = Number.parseFloat(value)
      if (Number.isFinite(mtime)) attributes.mtime = mtime
    } else if (keyword === 'mode') {
      const mode = Number.parseInt(value, 10)
      if (Number.isFinite(mode)) attributes.mode = mode
    }
  }

  return attributes
}

/**
 * Decompress the gzip layer, turning a broken archive into a clear error.
 */
function decompress(archive: Buffer): Buffer {
  try {
    return gunzipSync(archive)
  } catch (error) {
    throw new Error(`not a gzip archive: ${describeError(error)}`)
  }
}

/**
 * Turn an unknown thrown value into a sentence.
 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Decide where an entry goes, and refuse the ones that go nowhere safe.
 *
 * `strip` drops leading path components, the way `tar --strip-components`
 * does. An entry that is absolute, or that walks out of the target
 * directory with a `..` segment, is refused rather than sanitised: an
 * archive that tries to escape is not an archive worth guessing about.
 */
function safeRelativePath(entryPath: string, strip: number): string | undefined {
  if (entryPath.startsWith('/')) {
    throw new Error(`refusing to extract "${entryPath}": absolute paths are not allowed`)
  }
  const parts = entryPath.split('/').filter((part) => part !== '' && part !== '.')
  const stripped = parts.slice(strip)
  if (stripped.length === 0) return undefined
  if (stripped.some((part) => part === '..')) {
    throw new Error(`refusing to extract "${entryPath}": it escapes the target directory`)
  }
  const relativePath = stripped.join('/')
  if (isAbsolute(relativePath)) {
    throw new Error(`refusing to extract "${entryPath}": absolute paths are not allowed`)
  }
  return relativePath
}

/**
 * Create the directories an entry needs, refusing to walk through symlinks.
 */
function ensureParentDirectories(root: string, relativePath: string): void {
  const parts = relativePath.split('/')
  let current = root
  for (let index = 0; index < parts.length - 1; index += 1) {
    current = join(current, parts[index]!)
    const stat = lstatSafe(current)
    if (!stat) {
      mkdirSync(current, { recursive: true })
      continue
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`refusing to write through the symlink "${current}"`)
    }
    if (!stat.isDirectory()) {
      throw new Error(`"${current}" exists but is not a directory`)
    }
  }
}

/**
 * Create a directory, turning a name clash into a readable error.
 */
function makeDirectory(path: string): void {
  try {
    mkdirSync(path, { recursive: true })
  } catch (error) {
    throw new Error(`cannot create the directory "${path}": ${describeError(error)}`)
  }
}

/**
 * `lstat` that answers "there is nothing there" instead of throwing.
 */
function lstatSafe(path: string): Stats | undefined {
  try {
    return lstatSync(path)
  } catch {
    return undefined
  }
}

/**
 * Walk a directory and collect its contents as archive entries.
 */
function collectEntries(
  directory: string,
  prefix: string,
  entries: ArchiveEntry[],
  filter?: (relativePath: string) => boolean,
): void {
  const dirents = readdirSync(directory, { withFileTypes: true })
  dirents.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))

  for (const dirent of dirents) {
    const relativePath = prefix === '' ? dirent.name : `${prefix}/${dirent.name}`
    // A filter that rejects a directory also rejects everything under it:
    // the walk simply does not go there.
    if (filter && !filter(relativePath)) continue

    const absolute = join(directory, dirent.name)
    const stat = lstatSync(absolute)

    if (stat.isDirectory()) {
      entries.push({
        path: relativePath,
        data: Buffer.alloc(0),
        mode: stat.mode & 0o777,
        mtime: 0,
        directory: true,
      })
      collectEntries(absolute, relativePath, entries, filter)
    } else if (stat.isSymbolicLink()) {
      entries.push({
        path: relativePath,
        data: Buffer.alloc(0),
        mode: stat.mode & 0o777,
        mtime: 0,
        linkTarget: readlinkSync(absolute),
      })
    } else if (stat.isFile()) {
      entries.push({
        path: relativePath,
        data: readFileSync(absolute),
        mode: stat.mode & 0o777,
        mtime: 0,
      })
    }
    // Sockets, pipes and devices are left out: they mean nothing on
    // another machine, and pretending otherwise would be a lie in the
    // archive.
  }
}
