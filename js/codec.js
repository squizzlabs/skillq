/**
 * SkillUrlCodecSafe
 *
 * Compact URL-safe encoder/decoder for records shaped like:
 *
 * {
 *   type_id: number,
 *   level: number,           // 0-5
 *   training_start?: number, // unix time, optional
 *   training_end?: number    // unix time, optional
 * }
 *
 * Design goals:
 * - Small binary format
 * - URL-safe output using base64url
 * - Not human readable
 * - Safe for missing optional fields
 * - More compact than plain JSON
 *
 * Encoding format, version 3:
 *
 * Header:
 * - version: varuint
 * - timed_count: uint8
 *   - number of records that include training data (start and/or end)
 *   - these records are stored first, preserving relative order
 * - record_count: varuint
 *   - total number of records (timed + untimed)
 *
 * Record ordering:
 * - Records are reordered during encoding:
 *   - first `timed_count` records = records with training data
 *   - remaining records = records without training data
 * - Relative order within each group is preserved
 *
 * 1) type_id stream:
 * - Each record writes:
 *   - type_id_delta: signed varint (zig-zag encoded)
 *     - first record: type_id - 0
 *     - subsequent: type_id - previous type_id
 *
 * 2) level stream:
 * - Each record has:
 *   - level: 3 bits
 *
 * 3) flags stream (timed records only):
 * - 1 bit per timed record:
 *   - bit 0: training_start present
 * - Packed consecutively into bytes (LSB first)
 *
 * 4) timestamp stream (timed records only):
 * - For each timed record (in order):
 *   - if training_start present:
 *       - training_start_delta: varuint
 *         - stored as delta from previous training_start (initial = 0)
 *   - training_end: varuint
 *       - always present for timed records
 *       - represents duration / delta (not absolute time)
 */
const SkillUrlCodecSafe = (() => {
	/**
	 * Binary format version.
	 * Bump this if the encoding layout changes in the future.
	 */
	const VERSION = 3;

	/**
	 * Validates that a value is a JavaScript safe integer.
	 *
	 * @param {number} n - Value to validate.
	 * @param {string} name - Field name used in error messages.
	 * @throws {Error} If the value is not a safe integer.
	 */
	function assertSafeInt(n, name) {
		if (!Number.isSafeInteger(n)) {
			throw new Error(`${name} must be a safe integer`);
		}
	}

	/**
	 * Writes an unsigned variable-length integer to the output byte array.
	 *
	 * Varuint format:
	 * - Uses 7 bits of data per byte
	 * - High bit indicates continuation
	 *
	 * Example:
	 * - Small numbers use 1 byte
	 * - Larger numbers use more bytes
	 *
	 * @param {number[]} out - Output byte array.
	 * @param {number} value - Unsigned integer to write.
	 * @throws {Error} If value is negative or not a safe integer.
	 */
	function writeVarUint(out, value) {
		assertSafeInt(value, "varuint");

		if (value < 0) {
			throw new Error("varuint cannot be negative");
		}

		while (value >= 0x80) {
			out.push((value & 0x7f) | 0x80);
			value = Math.floor(value / 128);
		}

		out.push(value);
	}

	/**
	 * Reads an unsigned variable-length integer from a byte array.
	 *
	 * The current read position is stored in state.offset and is advanced
	 * as bytes are consumed.
	 *
	 * @param {Uint8Array} bytes - Source bytes.
	 * @param {{offset:number}} state - Mutable read state.
	 * @returns {number} The decoded unsigned integer.
	 * @throws {Error} If the input ends unexpectedly or grows beyond safe JS range.
	 */
	function readVarUint(bytes, state) {
		let result = 0;
		let shift = 0;

		while (true) {
			if (state.offset >= bytes.length) {
				throw new Error("Unexpected end of data while reading varuint");
			}

			const byte = bytes[state.offset++];
			result += (byte & 0x7f) * Math.pow(2, shift);

			if ((byte & 0x80) === 0) {
				break;
			}

			shift += 7;

			if (shift > 49) {
				throw new Error("Varuint too large for JS safe integers");
			}
		}

		return result;
	}

	/**
	 * Zig-zag encodes a signed integer into an unsigned integer.
	 *
	 * @param {number} value - Signed integer.
	 * @returns {number} Unsigned zig-zag encoded integer.
	 */
	function encodeZigZag(value) {
		return value >= 0 ? value * 2 : (-value * 2) - 1;
	}

	/**
	 * Zig-zag decodes an unsigned integer back into a signed integer.
	 *
	 * @param {number} value - Unsigned zig-zag encoded integer.
	 * @returns {number} Signed integer.
	 */
	function decodeZigZag(value) {
		return (value % 2 === 0) ? (value / 2) : -((value + 1) / 2);
	}

	/**
	 * Writes a signed variable-length integer to the output byte array.
	 *
	 * @param {number[]} out - Output byte array.
	 * @param {number} value - Signed integer to write.
	 */
	function writeVarInt(out, value) {
		assertSafeInt(value, "varint");
		writeVarUint(out, encodeZigZag(value));
	}

	/**
	 * Reads a signed variable-length integer from a byte array.
	 *
	 * @param {Uint8Array} bytes - Source bytes.
	 * @param {{offset:number}} state - Mutable read state.
	 * @returns {number} Decoded signed integer.
	 */
	function readVarInt(bytes, state) {
		return decodeZigZag(readVarUint(bytes, state));
	}

	/**
	 * Converts raw bytes into base64url text.
	 *
	 * Differences from normal base64:
	 * - '+' becomes '-'
	 * - '/' becomes '_'
	 * - trailing '=' padding is removed
	 *
	 * This makes the output safe to place inside a URL.
	 *
	 * @param {Uint8Array} bytes - Bytes to encode.
	 * @returns {string} Base64url string.
	 */
	function bytesToBase64Url(bytes) {
		let base64;

		if (typeof Buffer !== "undefined") {
			base64 = Buffer.from(bytes).toString("base64");
		} else {
			let binary = "";
			for (let i = 0; i < bytes.length; i++) {
				binary += String.fromCharCode(bytes[i]);
			}
			base64 = btoa(binary);
		}

		return base64
			.replace(/\+/g, "-")
			.replace(/\//g, "_")
			.replace(/=+$/g, "");
	}

	/**
	 * Converts a base64url string back into raw bytes.
	 *
	 * @param {string} str - Base64url input.
	 * @returns {Uint8Array} Decoded bytes.
	 */
	function base64UrlToBytes(str) {
		const base64 = str
			.replace(/-/g, "+")
			.replace(/_/g, "/")
			.padEnd(Math.ceil(str.length / 4) * 4, "=");

		if (typeof Buffer !== "undefined") {
			return Uint8Array.from(Buffer.from(base64, "base64"));
		}

		const binary = atob(base64);
		const bytes = new Uint8Array(binary.length);

		for (let i = 0; i < binary.length; i++) {
			bytes[i] = binary.charCodeAt(i);
		}

		return bytes;
	}

	/**
	 * Validates and normalizes a single record into the internal shape used
	 * by the encoder.
	 *
	 * Rules:
	 * - type_id must be a non-negative safe integer
	 * - level must be an integer between 0 and 5
	 * - training_start and training_end, when present, must be non-negative safe integers
	 *
	 * @param {object} rec - Input record.
	 * @returns {{
	 *   type_id:number,
	 *   level:number,
	 *   training_start?:number,
	 *   training_end?:number
	 * }} Normalized record.
	 * @throws {Error} If the record is invalid.
	 */
	function normalizeRecord(rec) {
		if (!rec || typeof rec !== "object") {
			throw new Error("Each record must be an object");
		}

		const out = {
			type_id: rec.type_id,
			level: rec.level
		};

		assertSafeInt(out.type_id, "type_id");
		assertSafeInt(out.level, "level");

		if (out.type_id < 0) {
			throw new Error("type_id cannot be negative");
		}

		if (out.level < 0 || out.level > 5) {
			throw new Error("level must be between 0 and 5");
		}

		if (rec.training_start !== undefined && rec.training_start !== null) {
			assertSafeInt(rec.training_start, "training_start");

			if (rec.training_start < 0) {
				throw new Error("training_start cannot be negative");
			}

			out.training_start = rec.training_start;
		}

		if (rec.training_end !== undefined && rec.training_end !== null) {
			assertSafeInt(rec.training_end, "training_end");

			if (rec.training_end < 0) {
				throw new Error("training_end cannot be negative");
			}

			out.training_end = rec.training_end;
		}

		return out;
	}

	/**
	 * Encodes an array of skill records into a compact base64url string.
	 *
	 * Behavior:
	 * - Validates all records
	 * - Writes the binary format described at the top of this file
	 * - Returns base64url text safe for use in URLs
	 *
	 * @param {Array<{
	 *   type_id:number,
	 *   level:number,
	 *   training_start?:number,
	 *   training_end?:number
	 * }>} records - Records to encode.
	 * @returns {string} Base64url-encoded compact payload.
	 * @throws {Error} If the input is not an array or contains invalid records.
	 */
	function encode(records) {
		if (!Array.isArray(records)) {
			throw new Error("encode() expects an array");
		}

		const normalized = records.map(normalizeRecord);

		const timed = [];
		const untimed = [];
		for (const r of normalized) {
			if (r.training_start !== undefined || r.training_end !== undefined) {
				timed.push(r);
			} else {
				untimed.push(r);
			}
		}
		const sorted = timed.concat(untimed);

		const out = [];

		// Write file format version.
		writeVarUint(out, VERSION);

		// Write timed count
		if (timed.length > 255) {
			throw new Error("Too many timed records");
		}
		out.push(timed.length);

		// Write total count
		writeVarUint(out, sorted.length);

		// Write type ids
		let prevTypeId = 0;
		for (const record of sorted) {
			writeVarInt(out, record.type_id - prevTypeId);
			prevTypeId = record.type_id;
		}

		// Write levels with bit packing
		let bitBuffer = 0;
		let bitCount = 0;
		for (const record of sorted) {
			bitBuffer |= (record.level & 0x07) << bitCount;
			bitCount += 3;
			while (bitCount >= 8) {
				out.push(bitBuffer & 0xff);
				bitBuffer >>= 8;
				bitCount -= 8;
			}
		}
		if (bitCount > 0) {
			out.push(bitBuffer);
		}

		// Write flags
		let flagBuf = 0;
		let flagBits = 0;
		for (let i = 0; i < timed.length; i++) {
			const record = timed[i];
			const hasStart = record.training_start !== undefined ? 1 : 0;
			flagBuf |= hasStart << flagBits;
			flagBits += 1;
			while (flagBits >= 8) {
				out.push(flagBuf & 0xff);
				flagBuf >>= 8;
				flagBits -= 8;
			}
		}
		if (flagBits > 0) {
			out.push(flagBuf);
		}

		let prevStart = 0;
		for (let i = 0; i < timed.length; i++) {
			const record = timed[i];
			const hasStart = record.training_start !== undefined;
			if (hasStart) {
				const deltaStart = record.training_start - prevStart;
				writeVarUint(out, deltaStart);
				prevStart = record.training_start;
			}
			writeVarUint(out, record.training_end);
		}

		return bytesToBase64Url(Uint8Array.from(out));
	}

	/**
	 * Decodes a base64url string produced by encode() back into skill records.
	 *
	 * Behavior:
	 * - Decodes base64url to bytes
	 * - Reads and validates the format version
	 * - Rebuilds type_id values using delta decoding
	 * - Reconstructs optional fields from the flags byte
	 *
	 * @param {string} encoded - Base64url string produced by encode().
	 * @returns {Array<{
	 *   type_id:number,
	 *   level:number,
	 *   training_start?:number,
	 *   training_end?:number
	 * }>} Decoded records.
	 * @throws {Error} If the input is malformed or the version is unsupported.
	 */
	function decode(encoded) {
		const bytes = base64UrlToBytes(encoded);
		const state = { offset: 0 };

		// Read and validate version.
		const version = readVarUint(bytes, state);
		if (version === 1) {
			return decodeV1(bytes, state);
		}
		if (version === 2) {
			return decodeV2(bytes, state);
		}
		if (version === 3) {
			return decodeV3(bytes, state);
		}
		throw new Error(`Unsupported version: ${version}`);
	}

	function decodeV1(bytes, state) {
		const count = readVarUint(bytes, state);
		const records = [];
		let prevTypeId = 0;

		for (let i = 0; i < count; i++) {
			const typeId = i === 0
				? readVarUint(bytes, state)
				: prevTypeId + readVarUint(bytes, state);

			prevTypeId = typeId;

			if (state.offset >= bytes.length) {
				throw new Error("Unexpected end of data while reading flags");
			}

			const flags = bytes[state.offset++];
			const level = flags & 0x07;
			const hasStart = (flags & (1 << 3)) !== 0;
			const hasEnd = (flags & (1 << 4)) !== 0;

			const rec = { type_id: typeId, level };
			if (hasStart) rec.training_start = readVarUint(bytes, state);
			if (hasEnd) rec.training_end = readVarUint(bytes, state);
			records.push(rec);
		}

		if (state.offset !== bytes.length) {
			throw new Error("Extra trailing bytes detected");
		}

		return records;
	}

	function decodeV2(bytes, state) {
		// Read record count.
		const count = readVarUint(bytes, state);
		const records = [];

		let prevTypeId = 0;

		for (let i = 0; i < count; i++) {
			// Read type_id as signed delta from previous.
			const typeId = prevTypeId + readVarInt(bytes, state);

			prevTypeId = typeId;

			if (state.offset >= bytes.length) {
				throw new Error("Unexpected end of data while reading flags");
			}

			const flags = bytes[state.offset++];
			const level = flags & 0x07;
			const hasStart = (flags & (1 << 3)) !== 0;
			const hasEnd = (flags & (1 << 4)) !== 0;

			const rec = {
				type_id: typeId,
				level
			};

			if (hasStart) {
				rec.training_start = readVarUint(bytes, state);
			}

			if (hasEnd) {
				rec.training_end = readVarUint(bytes, state);
			}

			records.push(rec);
		}

		if (state.offset !== bytes.length) {
			throw new Error("Extra trailing bytes detected");
		}

		return records;
	}

	function decodeV3(bytes, state) {
		if (state.offset >= bytes.length) {
			throw new Error("Unexpected end while reading timed count");
		}
		const timedCount = bytes[state.offset++];
		const count = readVarUint(bytes, state);
		const records = new Array(count);

		let prevTypeId = 0;
		for (let i = 0; i < count; i++) {
			const typeId = prevTypeId + readVarInt(bytes, state);
			prevTypeId = typeId;
			records[i] = { type_id: typeId };
		}

		let bitBuffer = 0;
		let bitCount = 0;
		for (let i = 0; i < count; i++) {
			while (bitCount < 3) {
				if (state.offset >= bytes.length) {
					throw new Error("Unexpected end while reading levels");
				}
				bitBuffer |= bytes[state.offset++] << bitCount;
				bitCount += 8;
			}
			records[i].level = bitBuffer & 0x07;
			bitBuffer >>= 3;
			bitCount -= 3;
		}

		const hasStartArr = new Array(timedCount);
		let flagBuf = 0;
		let flagBits = 0;
		for (let i = 0; i < timedCount; i++) {
			while (flagBits < 1) {
				if (state.offset >= bytes.length) {
					throw new Error("Unexpected end while reading flags");
				}
				flagBuf |= bytes[state.offset++] << flagBits;
				flagBits += 8;
			}
			hasStartArr[i] = flagBuf & 1;
			flagBuf >>= 1;
			flagBits -= 1;
		}

		let prevStart = 0;
		for (let i = 0; i < timedCount; i++) {
			const hasStart = hasStartArr[i] !== 0;
			if (hasStart) {
				const deltaStart = readVarUint(bytes, state);
				const start = prevStart + deltaStart;
				records[i].training_start = start;
				prevStart = start;
			}
			records[i].training_end = readVarUint(bytes, state);
		}

		if (state.offset !== bytes.length) {
			throw new Error("Extra trailing bytes detected");
		}

		return records;
	}

	/**
	 * Exposes the public API for this codec.
	 */
	return {
		encode,
		decode
	};
})();


// Example usage:
/*
const input = [
	{ type_id: 3400, level: 2, training_start: 1714000000 },
	{ type_id: 3301, level: 4, training_end: 1714003600 },
	{ type_id: 3300, level: 3, training_start: 1714000000, training_end: 1714001800 }
];

const encoded = SkillUrlCodecSafe.encode(input);
console.log("encoded:", encoded);

const decoded = SkillUrlCodecSafe.decode(encoded);
console.log("decoded:", decoded);
*/

/**
 * ShareSnapshotCodec
 *
 * Binary layout for compact (v2) share links. Everything in a share (skills,
 * queue, totals, jump clones and notes) is packed into one byte stream so it
 * can be compressed once, instead of each section being base64'd separately.
 *
 * Layout (all integers are LEB128 varuints unless noted):
 * - format version (= 2)
 * - character ID
 * - flags: 1 skills, 2 queue, 4 total SP, 8 wallet, 16 jump clones, 32 notes,
 *   64 attributes
 * - snapshot unix time
 * - [attributes: 5 bytes, charisma, intelligence, memory, perception, willpower]
 * - [total SP] [wallet balance in cents]
 * - skills: N, then the byte length and bytes of N range-coded values, one per
 *   SHARE_SKILL_INDEX entry (0 = not injected, 1-6 = level 0-5); then the count of extra skills
 *   not in the index, each as zig-zag type ID delta + level
 * - queue: length of SHARE_SKILL_INDEX when the share was made (row positions
 *   depend on it, so a longer list in a newer viewer must not change them);
 *   row count; rows whose level is not one above the skill's current level, as
 *   (row index, level); then per row its position among the listed skills still
 *   below V (1 byte, or 2 if there are 255+ such skills), where position ==
 *   that count escapes to raw type ID + level; first row's training start
 *   relative to the snapshot (0 = none); per row "has an end" and "exactly as
 *   predicted from the skill's rank and the stored attributes" bits, then a
 *   zig-zag correction for each row that was not exact.
 * - jump clones: location count, each as kind (0 text label, 1 station ID
 *   minus 60,000,000, 2 structure ID) + value; clone count; then a bit stream with, per clone:
 *   location index, "custom name" bit, "extra implants" bit, and for each of
 *   the 10 implant slots a "filled" bit, then either a "same implant as the
 *   last clone with this slot filled" bit or the implant's position in
 *   SHARE_IMPLANT_SLOTS (fixed bits per slot). Then custom names, then extra
 *   implants (ones not in the slot lists) as count + raw type IDs.
 * - notes: UTF-8 byte length + bytes
 */
const ShareSnapshotCodec = (() => {
	// 3: range-coded skill levels and bit-packed queue timing.
	// 2: the first compact format (shipped briefly); still decoded.
	const VERSION = 3;
	// Snapshot times are stored as seconds since 2026-01-01 UTC.
	const TIME_BASE = 1767225600;
	const FLAGS = { skills: 1, queue: 2, totalSP: 4, balance: 8, clones: 16, notes: 32, attributes: 64 };
	// Dogma attribute IDs 164-168, in the order they are stored.
	const ATTRIBUTE_IDS = [164, 165, 166, 167, 168];
	const LEVEL_SP = [0, 250, 1415, 8000, 45255, 256000];

	/**
	 * Seconds to train `level` from the previous level, or null when the
	 * skill's rank or training attributes are unknown.
	 * skillInfo(typeId) -> { rank, primary, secondary } (attribute IDs).
	 */
	function predictDuration(typeId, level, attributes, skillInfo) {
		if (!attributes || typeof skillInfo !== 'function') return null;
		if (level < 1 || level > 5) return 0;
		const info = skillInfo(typeId);
		const rank = Number(info?.rank) || 0;
		const primary = attributes[ATTRIBUTE_IDS.indexOf(Number(info?.primary))] || 0;
		const secondary = attributes[ATTRIBUTE_IDS.indexOf(Number(info?.secondary))] || 0;
		const spPerMinute = primary + secondary / 2;
		if (rank <= 0 || spPerMinute <= 0) return null;
		const needed = Math.ceil(LEVEL_SP[level] * rank) - Math.ceil(LEVEL_SP[level - 1] * rank);
		return Math.round((needed / spPerMinute) * 60);
	}
	/**
	 * Queue rows are stored as a position among the skills that can still be
	 * trained (current level below V), which fits in one byte for nearly every
	 * character, instead of a position in the whole skill list. `known` holds
	 * each indexed skill's current level (-1 = not injected, null = unknown)
	 * and is advanced row by row identically on both sides.
	 */
	function queueCandidates(known) {
		const candidates = [];
		for (let i = 0; i < known.length; i += 1) {
			if (known[i] === null || known[i] < 5) candidates.push(i);
		}
		return candidates;
	}

	function writeFixed(out, value, width) {
		out.push(value & 0xff);
		if (width === 2) out.push((value >> 8) & 0xff);
	}

	function readFixed(state, width) {
		if (state.pos + width > state.bytes.length) throw new Error('Truncated share queue');
		let value = state.bytes[state.pos++];
		if (width === 2) value |= state.bytes[state.pos++] << 8;
		return value;
	}

	function bitWriter() {
		const bytes = [];
		let acc = 0;
		let count = 0;
		return {
			write(value, width) {
				for (let i = 0; i < width; i += 1) {
					acc |= ((value >> i) & 1) << count;
					count += 1;
					if (count === 8) {
						bytes.push(acc);
						acc = 0;
						count = 0;
					}
				}
			},
			finish() {
				if (count > 0) bytes.push(acc);
				return bytes;
			}
		};
	}

	function bitReader(state) {
		let acc = 0;
		let count = 0;
		return {
			read(width) {
				let value = 0;
				for (let i = 0; i < width; i += 1) {
					if (count === 0) {
						if (state.pos >= state.bytes.length) throw new Error('Truncated share data');
						acc = state.bytes[state.pos++];
						count = 8;
					}
					value |= (acc & 1) << i;
					acc >>= 1;
					count -= 1;
				}
				return value;
			}
		};
	}

	/**
	 * Adaptive binary range coder (the one LZMA uses). Skill levels are very
	 * predictable from the previous skill's level (mostly V after V), which
	 * this captures far better than deflate: ~40 bytes instead of ~75.
	 */
	const RC_TOP = 0x1000000;
	const RC_MOVE_BITS = 3;
	function rangeEncoder() {
		const out = [];
		let low = 0;
		let range = 0xFFFFFFFF;
		let cache = 0;
		let cacheSize = 1;
		function shiftLow() {
			if (low < 0xFF000000 || low >= 0x100000000) {
				const carry = low >= 0x100000000 ? 1 : 0;
				let temp = cache;
				do {
					out.push((temp + carry) & 0xff);
					temp = 0xff;
				} while (--cacheSize !== 0);
				cache = Math.floor(low / RC_TOP) & 0xff;
			}
			cacheSize += 1;
			low = (low % RC_TOP) * 256;
		}
		return {
			encodeBit(probs, i, bit) {
				const bound = (range >>> 11) * probs[i];
				if (bit === 0) {
					range = bound;
					probs[i] += (2048 - probs[i]) >> RC_MOVE_BITS;
				} else {
					low += bound;
					range -= bound;
					probs[i] -= probs[i] >> RC_MOVE_BITS;
				}
				while (range < RC_TOP) {
					range = (range * 256) >>> 0;
					shiftLow();
				}
			},
			finish() {
				for (let i = 0; i < 5; i += 1) shiftLow();
				// The first byte is always 0 and trailing zeros are implied.
				const bytes = out.slice(1);
				while (bytes.length > 0 && bytes[bytes.length - 1] === 0) bytes.pop();
				return bytes;
			}
		};
	}

	function rangeDecoder(bytes) {
		let pos = 0;
		const next = () => (pos < bytes.length ? bytes[pos++] : 0);
		let range = 0xFFFFFFFF;
		let code = 0;
		for (let i = 0; i < 4; i += 1) code = (code * 256 + next()) >>> 0;
		return {
			decodeBit(probs, i) {
				const bound = (range >>> 11) * probs[i];
				let bit;
				if (code < bound) {
					range = bound;
					probs[i] += (2048 - probs[i]) >> RC_MOVE_BITS;
					bit = 0;
				} else {
					code -= bound;
					range -= bound;
					probs[i] -= probs[i] >> RC_MOVE_BITS;
					bit = 1;
				}
				while (range < RC_TOP) {
					range = (range * 256) >>> 0;
					code = (code * 256 + next()) >>> 0;
				}
				return bit;
			}
		};
	}

	// Skill level values 0-6 as a 3-bit tree, in the context of the previous one.
	const levelModel = () => new Array(8 * 8).fill(1024);
	function encodeLevels(levels) {
		const rc = rangeEncoder();
		const probs = levelModel();
		let previous = 6;
		for (const value of levels) {
			let node = 1;
			for (let b = 2; b >= 0; b -= 1) {
				const bit = (value >> b) & 1;
				rc.encodeBit(probs, previous * 8 + node, bit);
				node = node * 2 + bit;
			}
			previous = value;
		}
		return rc.finish();
	}

	function decodeLevels(bytes, count) {
		const rc = rangeDecoder(bytes);
		const probs = levelModel();
		const levels = [];
		let previous = 6;
		for (let i = 0; i < count; i += 1) {
			let node = 1;
			for (let b = 0; b < 3; b += 1) node = node * 2 + rc.decodeBit(probs, previous * 8 + node);
			const value = node - 8;
			if (value > 6) throw new Error('Invalid skill level');
			levels.push(value);
			previous = value;
		}
		return levels;
	}

	const bitsFor = (n) => (n <= 1 ? 0 : Math.ceil(Math.log2(n)));
	const SLOT_COUNT = 10;

	/** typeId -> [slot, position] for implants that fit their slot's bit width. */
	function implantSlotMapFor(implantSlots) {
		const map = new Map();
		for (let slot = 1; slot <= SLOT_COUNT; slot += 1) {
			const list = implantSlots?.lists?.[slot] || [];
			const capacity = 2 ** (implantSlots?.bits?.[slot] || 0);
			list.forEach((typeId, position) => {
				if (position < capacity && !map.has(typeId)) map.set(typeId, [slot, position]);
			});
		}
		return map;
	}

	const LOCATION_KIND = { label: 0, station: 1, structure: 2 };
	// NPC station IDs start at 60,000,000; storing the offset saves 2 bytes each.
	const STATION_ID_BASE = 60000000;
	const MAX_QUEUE = 25;
	const MAX_CLONES = 25;
	const MAX_IMPLANTS = 20;

	function writeUint(out, value) {
		let n = Math.max(0, Math.floor(Number(value) || 0));
		while (n >= 0x80) {
			out.push((n % 0x80) | 0x80);
			n = Math.floor(n / 0x80);
		}
		out.push(n);
	}

	function readUint(state) {
		let result = 0;
		let multiplier = 1;
		for (let i = 0; i < 8; i += 1) {
			if (state.pos >= state.bytes.length) throw new Error('Truncated share data');
			const byte = state.bytes[state.pos++];
			result += (byte & 0x7f) * multiplier;
			if (byte < 0x80) return result;
			multiplier *= 0x80;
		}
		throw new Error('Invalid share number');
	}

	const zigzag = (n) => (n >= 0 ? n * 2 : -n * 2 - 1);
	const unzigzag = (n) => (n % 2 === 0 ? n / 2 : -(n + 1) / 2);

	function writeText(out, text) {
		const bytes = new TextEncoder().encode(String(text || ''));
		writeUint(out, bytes.length);
		for (const b of bytes) out.push(b);
	}

	function readText(state) {
		const length = readUint(state);
		if (state.pos + length > state.bytes.length) throw new Error('Truncated share text');
		const text = new TextDecoder('utf-8', { fatal: true }).decode(state.bytes.subarray(state.pos, state.pos + length));
		state.pos += length;
		return text;
	}

	function skillIndexMap(skillIndex) {
		const map = new Map();
		skillIndex.forEach((typeId, index) => {
			if (!map.has(typeId)) map.set(typeId, index);
		});
		return map;
	}

	/**
	 * @param {object} snapshot
	 *   { snapshotUnix, totalSP?, balanceCents?, skills?: [{type_id, level}],
	 *     queue?: [{type_id, level, training_start?, training_end?}] (absolute unix),
	 *     clones?: [{name, locationId?, locationType?, locationLabel, implantTypeIds}],
	 *     notes? }
	 *   A section is included when its key is present (not undefined).
	 */
	function encode(snapshot, skillIndex, skillInfo = null, implantSlots = null) {
		const out = [VERSION];
		const implantSlotMap = implantSlotMapFor(implantSlots);
		writeUint(out, snapshot.characterId);
		const indexOf = skillIndexMap(skillIndex);
		let flags = 0;
		if (snapshot.skills !== undefined) flags |= FLAGS.skills;
		if (snapshot.queue !== undefined) flags |= FLAGS.queue;
		if (snapshot.totalSP !== undefined) flags |= FLAGS.totalSP;
		if (snapshot.balanceCents !== undefined) flags |= FLAGS.balance;
		if (snapshot.clones !== undefined) flags |= FLAGS.clones;
		if (snapshot.notes !== undefined) flags |= FLAGS.notes;
		const queueRows = flags & FLAGS.queue
			? snapshot.queue.filter((r) => Number(r.type_id) > 0).slice(0, MAX_QUEUE)
			: [];
		// Attributes are only worth storing when every queued skill's duration
		// can be predicted. If skill data is missing, exact durations are kept
		// instead, so the link never depends on data the viewer may not have.
		const attributes = Array.isArray(snapshot.attributes)
			&& snapshot.attributes.length === 5
			&& snapshot.attributes.every((v) => Number.isInteger(v) && v > 0 && v < 256)
			&& queueRows.length > 0
			&& queueRows.every((r) => predictDuration(Number(r.type_id), Number(r.level) || 0, snapshot.attributes, skillInfo) !== null)
			? snapshot.attributes
			: null;
		if (attributes) flags |= FLAGS.attributes;
		writeUint(out, flags);
		writeUint(out, Math.max(0, Number(snapshot.snapshotUnix) - TIME_BASE));
		if (attributes) out.push(...attributes);
		let known = new Array(skillIndex.length).fill(null);
		if (flags & FLAGS.totalSP) writeUint(out, snapshot.totalSP);
		if (flags & FLAGS.balance) writeUint(out, snapshot.balanceCents);

		if (flags & FLAGS.skills) {
			const levels = new Array(skillIndex.length).fill(0);
			const extras = new Map();
			for (const skill of snapshot.skills) {
				const typeId = Number(skill.type_id);
				const level = Math.max(0, Math.min(5, Number(skill.level) || 0));
				if (!Number.isSafeInteger(typeId) || typeId <= 0) continue;
				if (indexOf.has(typeId)) {
					const i = indexOf.get(typeId);
					levels[i] = Math.max(levels[i], level + 1);
				} else {
					extras.set(typeId, Math.max(extras.get(typeId) ?? 0, level));
				}
			}
			// Trailing never-injected skills cost nothing.
			let used = levels.length;
			while (used > 0 && levels[used - 1] === 0) used -= 1;
			writeUint(out, used);
			const coded = encodeLevels(levels.slice(0, used));
			writeUint(out, coded.length);
			for (const b of coded) out.push(b);
			known = levels.map((value) => value - 1);
			const extraRows = [...extras.entries()].sort((a, b) => a[0] - b[0]);
			writeUint(out, extraRows.length);
			let prev = 0;
			for (const [typeId, level] of extraRows) {
				writeUint(out, zigzag(typeId - prev));
				out.push(level);
				prev = typeId;
			}
		}

		if (flags & FLAGS.queue) {
			const rows = queueRows;
			writeUint(out, skillIndex.length);
			writeUint(out, rows.length);
			const surprises = [];
			const rowBytes = [];
			rows.forEach((row, rowIndex) => {
				const typeId = Number(row.type_id);
				const level = Math.max(0, Math.min(5, Number(row.level) || 0));
				const candidates = queueCandidates(known);
				const width = candidates.length + 1 <= 256 ? 1 : 2;
				const i = indexOf.has(typeId) ? indexOf.get(typeId) : -1;
				const position = i >= 0 ? candidates.indexOf(i) : -1;
				if (position < 0) {
					// Escape: a skill outside the list, or one already at V.
					writeFixed(rowBytes, candidates.length, width);
					writeUint(rowBytes, typeId);
					rowBytes.push(level);
					if (i >= 0) known[i] = level;
					return;
				}
				writeFixed(rowBytes, position, width);
				const expected = known[i] === null ? 1 : known[i] + 1;
				if (level !== expected) surprises.push([rowIndex, level]);
				known[i] = level;
			});
			// Rows whose level is not "one above the current level" come first,
			// so the decoder can track levels while reading the rows.
			writeUint(out, surprises.length);
			for (const [rowIndex, level] of surprises) {
				writeUint(out, rowIndex);
				out.push(level);
			}
			for (const b of rowBytes) out.push(b);
			const firstStart = rows.length ? Math.max(0, Number(rows[0].training_start) || 0) : 0;
			// Stored relative to the snapshot time (0 = no start).
			writeUint(out, firstStart > 0 ? zigzag(Number(snapshot.snapshotUnix) - firstStart) + 1 : 0);
			// Per row two flag bits ("has an end", "exactly as predicted"), then
			// the corrections for rows that were not exact.
			let boundary = firstStart;
			const timeBits = bitWriter();
			const corrections = [];
			for (const row of rows) {
				const end = Math.max(0, Number(row.training_end) || 0);
				timeBits.write(end > 0 ? 1 : 0, 1);
				if (end === 0) continue;
				const predicted = boundary > 0 && attributes
					? predictDuration(Number(row.type_id), Number(row.level) || 0, attributes, skillInfo) || 0
					: 0;
				const correction = end - boundary - predicted;
				timeBits.write(correction === 0 ? 1 : 0, 1);
				if (correction !== 0) corrections.push(zigzag(correction));
				boundary = end;
			}
			for (const b of timeBits.finish()) out.push(b);
			for (const value of corrections) writeUint(out, value);
		}

		if (flags & FLAGS.clones) {
			const clones = snapshot.clones.slice(0, MAX_CLONES);
			const locations = [];
			const locationKeys = new Map();
			const cloneLocation = clones.map((clone) => {
				const id = Number(clone.locationId) || 0;
				const type = String(clone.locationType || '').toLowerCase();
				let loc;
				if (id >= STATION_ID_BASE && type === 'station') loc = [LOCATION_KIND.station, id];
				else if (id > 0 && type === 'structure') loc = [LOCATION_KIND.structure, id];
				else loc = [LOCATION_KIND.label, String(clone.locationLabel || '').slice(0, 200)];
				const key = loc.join(':');
				if (!locationKeys.has(key)) {
					locationKeys.set(key, locations.length);
					locations.push(loc);
				}
				return locationKeys.get(key);
			});
			writeUint(out, locations.length);
			for (const [kind, value] of locations) {
				out.push(kind);
				if (kind === LOCATION_KIND.label) writeText(out, value);
				else if (kind === LOCATION_KIND.station) writeUint(out, value - STATION_ID_BASE);
				else writeUint(out, value);
			}
			writeUint(out, clones.length);
			const bits = bitWriter();
			const locationBits = bitsFor(locations.length);
			const lastInSlot = new Array(SLOT_COUNT + 1).fill(null);
			const names = [];
			const extras = [];
			clones.forEach((clone, index) => {
				bits.write(cloneLocation[index], locationBits);
				const name = String(clone.name || '').slice(0, 100);
				const customName = name !== '' && name !== `Jump Clone ${index + 1}`;
				bits.write(customName ? 1 : 0, 1);
				if (customName) names.push(name);
				const implants = [...new Set((clone.implantTypeIds || [])
					.map(Number)
					.filter((id) => Number.isSafeInteger(id) && id > 0))]
					.slice(0, MAX_IMPLANTS);
				const bySlot = new Array(SLOT_COUNT + 1).fill(null);
				const extra = [];
				for (const id of implants) {
					const hit = implantSlotMap.get(id);
					if (hit && bySlot[hit[0]] === null) bySlot[hit[0]] = hit[1];
					else extra.push(id);
				}
				bits.write(extra.length > 0 ? 1 : 0, 1);
				if (extra.length > 0) extras.push(extra.sort((a, b) => a - b));
				for (let slot = 1; slot <= SLOT_COUNT; slot += 1) {
					const position = bySlot[slot];
					bits.write(position === null ? 0 : 1, 1);
					if (position === null) continue;
					if (lastInSlot[slot] !== null) {
						const same = lastInSlot[slot] === position;
						bits.write(same ? 1 : 0, 1);
						if (same) continue;
					}
					bits.write(position, implantSlots.bits[slot]);
					lastInSlot[slot] = position;
				}
			});
			for (const b of bits.finish()) out.push(b);
			for (const name of names) writeText(out, name);
			for (const extra of extras) {
				writeUint(out, extra.length);
				for (const id of extra) writeUint(out, id);
			}
		}

		if (flags & FLAGS.notes) writeText(out, snapshot.notes);
		return Uint8Array.from(out);
	}

	function decode(bytes, skillIndex, skillInfo = null, implantSlots = null) {
		const state = { bytes, pos: 0 };
		const version = readUint(state);
		if (version !== VERSION && version !== 2) throw new Error('Unsupported share format');
		const characterId = readUint(state);
		const flags = readUint(state);
		const result = { characterId, snapshotUnix: readUint(state) + TIME_BASE };
		let known = new Array(skillIndex.length).fill(null);
		let attributes = null;
		if (flags & FLAGS.attributes) {
			if (state.pos + 5 > bytes.length) throw new Error('Truncated share attributes');
			attributes = Array.from(bytes.subarray(state.pos, state.pos + 5));
			state.pos += 5;
			result.attributes = attributes;
		}
		if (flags & FLAGS.totalSP) result.totalSP = readUint(state);
		if (flags & FLAGS.balance) result.balanceCents = readUint(state);

		if (flags & FLAGS.skills) {
			const used = readUint(state);
			if (used > skillIndex.length) throw new Error('Share needs a newer skill list');
			const skills = [];
			let levels;
			if (version === 2) {
				if (state.pos + used > bytes.length) throw new Error('Truncated share skills');
				levels = Array.from(bytes.subarray(state.pos, state.pos + used));
				state.pos += used;
				if (levels.some((value) => value > 6)) throw new Error('Invalid skill level');
			} else {
				const codedLength = readUint(state);
				if (state.pos + codedLength > bytes.length) throw new Error('Truncated share skills');
				levels = decodeLevels(bytes.subarray(state.pos, state.pos + codedLength), used);
				state.pos += codedLength;
			}
			levels.forEach((value, i) => {
				if (value > 0) skills.push({ type_id: skillIndex[i], level: value - 1 });
			});
			known = known.map((_, i) => (i < used ? levels[i] - 1 : -1));
			const extraCount = readUint(state);
			let prev = 0;
			for (let i = 0; i < extraCount; i += 1) {
				prev += unzigzag(readUint(state));
				const level = bytes[state.pos++];
				if (!(level <= 5) || prev <= 0) throw new Error('Invalid extra skill');
				skills.push({ type_id: prev, level });
			}
			result.skills = skills;
		}

		if (flags & FLAGS.queue) {
			// Use the skill list exactly as long as it was for the sharer: skills
			// appended since then must not shift positions or the escape marker.
			const listLength = readUint(state);
			if (listLength > skillIndex.length) throw new Error('Share needs a newer skill list');
			known = known.slice(0, listLength);
			const count = readUint(state);
			if (count > MAX_QUEUE) throw new Error('Too many queue rows');
			const surprises = new Map();
			const surpriseCount = readUint(state);
			if (surpriseCount > count) throw new Error('Invalid queue levels');
			for (let k = 0; k < surpriseCount; k += 1) {
				const rowIndex = readUint(state);
				const level = bytes[state.pos++];
				if (rowIndex >= count || !(level <= 5)) throw new Error('Invalid queue levels');
				surprises.set(rowIndex, level);
			}
			const queue = [];
			for (let r = 0; r < count; r += 1) {
				const candidates = queueCandidates(known);
				const width = candidates.length + 1 <= 256 ? 1 : 2;
				const position = readFixed(state, width);
				if (position === candidates.length) {
					const typeId = readUint(state);
					const level = bytes[state.pos++];
					if (!(level <= 5) || typeId <= 0) throw new Error('Invalid queue row');
					const i = skillIndex.indexOf(typeId);
					if (i >= 0 && i < listLength) known[i] = level;
					queue.push({ type_id: typeId, level });
					continue;
				}
				if (position > candidates.length) throw new Error('Invalid queue row');
				const i = candidates[position];
				const level = surprises.has(r) ? surprises.get(r) : (known[i] === null ? 1 : known[i] + 1);
				if (level > 5) throw new Error('Invalid queue row');
				known[i] = level;
				queue.push({ type_id: skillIndex[i], level });
			}
			const encodedStart = readUint(state);
			const firstStart = encodedStart > 0 ? result.snapshotUnix - unzigzag(encodedStart - 1) : 0;
			// Version 2 stored one varint per row instead: 0 = no end, else
			// zig-zag correction + 1.
			let flagsPerRow;
			if (version === 2) {
				flagsPerRow = queue.map(() => {
					const value = readUint(state);
					return { hasEnd: value > 0, exact: false, correction: value > 0 ? unzigzag(value - 1) : 0 };
				});
			} else {
				const timeBits = bitReader(state);
				flagsPerRow = queue.map(() => {
					const hasEnd = timeBits.read(1) === 1;
					return { hasEnd, exact: hasEnd && timeBits.read(1) === 1 };
				});
			}
			let boundary = firstStart;
			queue.forEach((row, index) => {
				// Each row starts where the previous one ended, like the live queue.
				if (boundary > 0) row.training_start = boundary;
				// Always present (0 = unknown, e.g. a paused queue), so a queue row
				// can never be mistaken for a trained skill.
				row.training_end = 0;
				const { hasEnd, exact, correction } = flagsPerRow[index];
				if (!hasEnd) return;
				let predicted = 0;
				if (boundary > 0 && attributes) {
					predicted = predictDuration(row.type_id, row.level, attributes, skillInfo);
					if (predicted === null) throw new Error('Skill data needed to read this share is unavailable');
				}
				if (version === 2) boundary += predicted + correction;
				else boundary += predicted + (exact ? 0 : unzigzag(readUint(state)));
				row.training_end = boundary;
			});
			result.queue = queue;
		}

		if (flags & FLAGS.clones) {
			const locationCount = readUint(state);
			const locations = [];
			for (let i = 0; i < locationCount; i += 1) {
				const kind = bytes[state.pos++];
				if (kind === LOCATION_KIND.label) locations.push({ locationLabel: readText(state) });
				else if (kind === LOCATION_KIND.station) locations.push({ locationId: readUint(state) + STATION_ID_BASE, locationType: 'station' });
				else if (kind === LOCATION_KIND.structure) locations.push({ locationId: readUint(state), locationType: 'structure' });
				else throw new Error('Invalid clone location');
			}
			const cloneCount = readUint(state);
			if (cloneCount > MAX_CLONES) throw new Error('Too many clones');
			const bits = bitReader(state);
			const locationBits = bitsFor(locations.length);
			const lastInSlot = new Array(SLOT_COUNT + 1).fill(null);
			const rows = [];
			for (let i = 0; i < cloneCount; i += 1) {
				const location = locations[bits.read(locationBits)];
				if (!location) throw new Error('Invalid clone location');
				const customName = bits.read(1) === 1;
				const hasExtras = bits.read(1) === 1;
				const implantTypeIds = [];
				for (let slot = 1; slot <= SLOT_COUNT; slot += 1) {
					if (bits.read(1) === 0) continue;
					let position = lastInSlot[slot];
					if (position === null || bits.read(1) === 0) {
						position = bits.read(implantSlots?.bits?.[slot] || 0);
					}
					const typeId = implantSlots?.lists?.[slot]?.[position];
					if (!typeId) throw new Error('Share needs a newer implant list');
					implantTypeIds.push(typeId);
					lastInSlot[slot] = position;
				}
				rows.push({ location, customName, hasExtras, implantTypeIds });
			}
			const clones = rows.map((row, i) => ({
				name: row.customName ? readText(state) : `Jump Clone ${i + 1}`,
				...row.location,
				implantTypeIds: row.implantTypeIds
			}));
			rows.forEach((row, i) => {
				if (!row.hasExtras) return;
				const count = readUint(state);
				if (count > MAX_IMPLANTS) throw new Error('Too many implants');
				for (let j = 0; j < count; j += 1) clones[i].implantTypeIds.push(readUint(state));
			});
			result.clones = clones;
		}

		if (flags & FLAGS.notes) result.notes = readText(state);
		if (state.pos !== bytes.length) throw new Error('Unexpected trailing share data');
		return result;
	}

	return { VERSION, ATTRIBUTE_IDS, encode, decode, predictDuration };
})();
