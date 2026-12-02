package io.github.whatmekota.playhound.crash

/**
 * A native crash's record as Android 12+ hands it over
 * (ApplicationExitInfo.getTraceInputStream for REASON_CRASH_NATIVE): a
 * protobuf tombstone (AOSP system/core/debuggerd/proto/tombstone.proto), not
 * text. Read as text it came out as garbage, and its first bytes held some
 * idle threads rather than the one that crashed. This reads the parts worth
 * a report, as Android's own text tombstone shows them: the signal and fault
 * address, the abort message and causes, the crashed thread's backtrace, the
 * other threads' names and the process's last log lines.
 *
 * Only the fields below are read; anything else is skipped by its wire type,
 * so a newer Android with more fields still reads.
 */
internal object Tombstone {
    /** The crashed thread's frames shown, at most. */
    private const val MAX_FRAMES = 64
    /** The process's own last log lines shown, at most. */
    private const val MAX_LOG_LINES = 40

    private class Frame(val pc: Long, val function: String, val offset: Long, val file: String, val buildId: String)

    private class Thread(val id: Long, val name: String, val frames: List<Frame>, val notes: List<String>)

    private class LogLine(val time: String, val tid: Long, val priority: Long, val tag: String, val message: String)

    /** A tombstone as readable text, or null when `bytes` isn't one. */
    fun toText(bytes: ByteArray): String? {
        return try {
            read(bytes)
        }
        catch (_: Exception) {
            null
        }
    }

    private fun read(bytes: ByteArray): String? {
        var fingerprint = ""
        var timestamp = ""
        var tid = -1L
        var signal: Map<Int, Any> = emptyMap()
        var abort = ""
        val causes = mutableListOf<String>()
        val threads = mutableListOf<Thread>()
        val logs = mutableListOf<LogLine>()
        val r = Proto(bytes, 0, bytes.size)
        while (r.more()) {
            val (field, wire) = r.tag()
            when {
                field == 2 && wire == 2 -> fingerprint = r.string()
                field == 4 && wire == 2 -> timestamp = r.string()
                field == 6 && wire == 0 -> tid = r.varint()
                field == 10 && wire == 2 -> signal = r.message().fields()
                field == 14 && wire == 2 -> abort = r.string()
                field == 15 && wire == 2 -> r.message().fields()[1]?.let { causes += it as String }
                field == 16 && wire == 2 -> {
                    val entry = r.message()
                    while (entry.more()) {
                        val (f, w) = entry.tag()
                        if (f == 2 && w == 2) threads += thread(entry.message()) else entry.skip(w)
                    }
                }
                field == 18 && wire == 2 -> logs += logBuffer(r.message())
                else -> r.skip(wire)
            }
        }
        // Not a tombstone: no signal and no threads (a text trace, or noise).
        if (signal.isEmpty() && threads.isEmpty()) return null

        val sb = StringBuilder()
        if (fingerprint.isNotEmpty()) sb.append("Build: ").append(fingerprint).append('\n')
        if (timestamp.isNotEmpty()) sb.append("Time: ").append(timestamp).append('\n')
        if (signal.isNotEmpty()) {
            sb.append("Signal ").append(signal[1] ?: "?").append(" (").append(signal[2] ?: "?").append("), code ")
                .append(signal[3] ?: "?").append(" (").append(signal[4] ?: "?").append(')')
            if (signal[8] == 1L) sb.append(", fault addr 0x").append(hex(signal[9] as? Long ?: 0L))
            if (signal[5] == 1L) sb.append(", sent by pid ").append(signal[7] ?: "?").append(" uid ").append(signal[6] ?: "?")
            sb.append('\n')
        }
        if (abort.isNotEmpty()) sb.append("Abort message: '").append(abort).append("'\n")
        for (c in causes) sb.append("Cause: ").append(c).append('\n')

        val crashed = threads.firstOrNull { it.id == tid }
        if (crashed != null) {
            sb.append("Crashed thread: ").append(crashed.id).append(" \"").append(crashed.name).append("\"\n")
            for (n in crashed.notes) sb.append("  ").append(n).append('\n')
            sb.append("backtrace:\n")
            crashed.frames.take(MAX_FRAMES).forEachIndexed { i, f ->
                sb.append("  #").append(i.toString().padStart(2, '0')).append(" pc 0x").append(hex(f.pc)).append("  ")
                sb.append(f.file.ifEmpty { "<unknown>" })
                if (f.function.isNotEmpty()) sb.append(" (").append(f.function).append('+').append(f.offset).append(')')
                if (f.buildId.isNotEmpty()) sb.append(" (BuildId: ").append(f.buildId).append(')')
                sb.append('\n')
            }
            if (crashed.frames.size > MAX_FRAMES) sb.append("  … ").append(crashed.frames.size - MAX_FRAMES).append(" more frames\n")
        }
        else {
            sb.append("Crashed thread ").append(tid).append(" isn't in the record.\n")
        }
        val others = threads.filter { it !== crashed }.map { it.name.ifEmpty { it.id.toString() } }.sorted()
        if (others.isNotEmpty()) sb.append("Other threads (").append(others.size).append("): ").append(others.joinToString(", ")).append('\n')

        if (logs.isNotEmpty()) {
            sb.append("Last log lines:\n")
            for (l in logs.takeLast(MAX_LOG_LINES)) {
                sb.append("  ").append(l.time).append(' ').append(l.tid).append(' ').append(priorityLetter(l.priority))
                    .append(' ').append(l.tag).append(": ").append(l.message.trimEnd()).append('\n')
            }
        }
        return sb.toString()
    }

    private fun thread(m: Proto): Thread {
        var id = 0L
        var name = ""
        val frames = mutableListOf<Frame>()
        val notes = mutableListOf<String>()
        while (m.more()) {
            val (f, w) = m.tag()
            when {
                f == 1 && w == 0 -> id = m.varint()
                f == 2 && w == 2 -> name = m.string()
                f == 4 && w == 2 -> {
                    val fr = m.message().fields()
                    frames += Frame(
                        pc = fr[2] as? Long ?: 0L,
                        function = fr[4] as? String ?: "",
                        offset = fr[5] as? Long ?: 0L,
                        file = fr[6] as? String ?: "",
                        buildId = fr[8] as? String ?: "",
                    )
                }
                f == 7 && w == 2 -> notes += m.string()
                else -> m.skip(w)
            }
        }
        return Thread(id, name, frames, notes)
    }

    private fun logBuffer(m: Proto): List<LogLine> {
        val out = mutableListOf<LogLine>()
        while (m.more()) {
            val (f, w) = m.tag()
            if (f == 2 && w == 2) {
                val l = m.message().fields()
                out += LogLine(
                    time = l[1] as? String ?: "",
                    tid = l[3] as? Long ?: 0L,
                    priority = l[4] as? Long ?: 0L,
                    tag = l[5] as? String ?: "",
                    message = l[6] as? String ?: "",
                )
            }
            else m.skip(w)
        }
        return out
    }

    private fun priorityLetter(p: Long) = when (p.toInt()) {
        2 -> 'V'; 3 -> 'D'; 4 -> 'I'; 5 -> 'W'; 6 -> 'E'; 7 -> 'F'
        else -> '?'
    }

    private fun hex(v: Long) = java.lang.Long.toHexString(v).padStart(16, '0')

    /** Just enough of a protobuf reader: varints, lengths, skipping. */
    private class Proto(private val b: ByteArray, private var pos: Int, private val end: Int) {
        fun more() = pos < end

        fun varint(): Long {
            var shift = 0
            var out = 0L
            while (true) {
                require(pos < end) { "truncated varint" }
                val x = b[pos++].toInt() and 0xff
                out = out or ((x and 0x7f).toLong() shl shift)
                if (x and 0x80 == 0) return out
                shift += 7
                require(shift < 64) { "varint too long" }
            }
        }

        fun tag(): Pair<Int, Int> {
            val t = varint()
            return (t ushr 3).toInt() to (t and 7).toInt()
        }

        private fun length(): Int {
            val n = varint()
            require(n >= 0 && n <= end - pos) { "length past the end" }
            return n.toInt()
        }

        fun message(): Proto {
            val n = length()
            val sub = Proto(b, pos, pos + n)
            pos += n
            return sub
        }

        fun string(): String {
            val n = length()
            val s = String(b, pos, n, Charsets.UTF_8)
            pos += n
            return s
        }

        fun skip(wire: Int) {
            when (wire) {
                0 -> varint()
                1 -> { require(end - pos >= 8) { "truncated" }; pos += 8 }
                2 -> { val n = length(); pos += n } // length() moves pos first
                5 -> { require(end - pos >= 4) { "truncated" }; pos += 4 }
                else -> throw IllegalArgumentException("wire type $wire")
            }
        }

        /**
         * A small message's fields by number: varints as Long, length-
         * delimited ones as String (every such field read this way is text).
         * A repeated field keeps its last value.
         */
        fun fields(): Map<Int, Any> {
            val out = HashMap<Int, Any>()
            while (more()) {
                val (f, w) = tag()
                when (w) {
                    0 -> out[f] = varint()
                    2 -> out[f] = string()
                    else -> skip(w)
                }
            }
            return out
        }
    }
}
