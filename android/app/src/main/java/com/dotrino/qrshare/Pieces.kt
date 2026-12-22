package com.dotrino.qrshare

import java.util.BitSet

/** Which pieces of a file went out and which ones the other side already has. */
class Pieces(val size: Long, val piece: Int) {
    val of: Int = maxOf(1L, (size + piece - 1) / piece).also { require(it <= MAX) { "too many pieces: $it" } }.toInt()
    private val acked = BitSet(of)
    private var sent = BitSet(of)
    var got = 0; private set
    private var out = 0

    val done: Boolean get() = got == of

    /** The next piece to send, or null when all went out or [window] are on their way. */
    fun next(window: Int): Int? {
        if (out - got >= window) return null
        val i = sent.nextClearBit(0)
        if (i >= of) return null
        sent.set(i); out++
        return i
    }

    /** False if it says nothing new. */
    fun ack(i: Int): Boolean {
        if (i < 0 || i >= of || acked.get(i)) return false
        acked.set(i); got++
        if (!sent.get(i)) { sent.set(i); out++ }
        return true
    }

    /** What is not acknowledged goes out again. */
    fun resend() { sent = acked.clone() as BitSet; out = got }

    fun offset(i: Int): Long = i.toLong() * piece
    fun length(i: Int): Int = minOf(piece.toLong(), size - offset(i)).toInt()

    /** The web accepts up to this many pieces per file (`MAX_PIECES`). */
    companion object { const val MAX = 1L shl 22 }
}
