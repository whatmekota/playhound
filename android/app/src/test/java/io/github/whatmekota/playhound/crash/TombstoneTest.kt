package io.github.whatmekota.playhound.crash

import java.io.ByteArrayOutputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TombstoneTest {
    /** Just enough of a protobuf writer to make a tombstone. */
    private class Msg {
        private val out = ByteArrayOutputStream()

        private fun varint(v: Long) {
            var x = v
            while (true) {
                if (x and 0x7fL.inv() == 0L) { out.write(x.toInt()); return }
                out.write(((x and 0x7f) or 0x80).toInt())
                x = x ushr 7
            }
        }

        fun int(field: Int, v: Long) = apply { varint((field shl 3).toLong()); varint(v) }
        fun bytes(field: Int, b: ByteArray) = apply { varint(((field shl 3) or 2).toLong()); varint(b.size.toLong()); out.write(b) }
        fun str(field: Int, s: String) = bytes(field, s.toByteArray())
        fun msg(field: Int, m: Msg) = bytes(field, m.toBytes())
        fun toBytes(): ByteArray = out.toByteArray()
    }

    private fun thread(id: Long, name: String, vararg frames: Msg) =
        Msg().int(1, id).str(2, name).apply { frames.forEach { msg(4, it) } }

    private fun frame(pc: Long, function: String, offset: Long, file: String, buildId: String = "") =
        Msg().int(1, pc - 0x1000).int(2, pc).str(4, function).int(5, offset).str(6, file).apply { if (buildId.isNotEmpty()) str(8, buildId) }

    private fun tombstone(): ByteArray {
        val signal = Msg().int(1, 11).str(2, "SIGSEGV").int(3, 1).str(4, "SEGV_MAPERR").int(8, 1).int(9, 0x10)
        val idle = thread(12400, "ImageReader-1x1", frame(0x7a00, "syscall", 28, "/apex/com.android.runtime/lib64/bionic/libc.so"))
        val crashed = thread(
            12520, "RenderThread",
            frame(0x1234, "glDrawArrays", 12, "/vendor/lib64/egl/libGLESv2_adreno.so", "406f73e9"),
            frame(0x5678, "", 0, "/product/app/WebViewGoogle/WebViewGoogle.apk!libwebviewchromium.so"),
        )
        val log = Msg().str(1, "11-28 01:07:15.583").int(2, 12500).int(3, 12520).int(4, 7).str(5, "libc").str(6, "Fatal signal 11 (SIGSEGV)\n")
        return Msg()
            .int(1, 1)
            .str(2, "samsung/dm3qcsx/dm3q:17/release-keys")
            .str(4, "2026-11-28 01:07:15.583687874-0500")
            .int(5, 12500).int(6, 12520)
            .msg(10, signal)
            .msg(15, Msg().str(1, "null pointer dereference"))
            // Map entries in any order: the idle thread first, as in a real report.
            .msg(16, Msg().int(1, 12400).msg(2, idle))
            .msg(16, Msg().int(1, 12520).msg(2, crashed))
            .msg(18, Msg().str(1, "main").msg(2, log))
            .toBytes()
    }

    @Test
    fun readsTheCrashedThreadWhereverItIs() {
        val text = Tombstone.toText(tombstone())!!
        assertTrue(text, text.contains("Signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0000000000000010"))
        assertTrue(text, text.contains("Cause: null pointer dereference"))
        assertTrue(text, text.contains("Crashed thread: 12520 \"RenderThread\""))
        assertTrue(text, text.contains("#00 pc 0x0000000000001234  /vendor/lib64/egl/libGLESv2_adreno.so (glDrawArrays+12) (BuildId: 406f73e9)"))
        assertTrue(text, text.contains("#01 pc 0x0000000000005678  /product/app/WebViewGoogle/WebViewGoogle.apk!libwebviewchromium.so\n"))
        assertTrue(text, text.contains("Other threads (1): ImageReader-1x1"))
        assertTrue(text, text.contains("11-28 01:07:15.583 12520 F libc: Fatal signal 11 (SIGSEGV)\n"))
        assertTrue(text, !text.contains("syscall"))
    }

    @Test
    fun skipsFieldsItDoesNotKnow() {
        val newer = Msg().int(99, 5).str(98, "from a newer Android").toBytes() + tombstone()
        assertEquals(Tombstone.toText(tombstone()), Tombstone.toText(newer))
    }

    @Test
    fun textOrBrokenBytesAreNotATombstone() {
        assertNull(Tombstone.toText("----- pid 123 at 2026-11-28 -----\nCmd line: io.github\n".toByteArray()))
        assertNull(Tombstone.toText(tombstone().copyOf(200)))
        assertNull(Tombstone.toText(ByteArray(0)))
    }
}
