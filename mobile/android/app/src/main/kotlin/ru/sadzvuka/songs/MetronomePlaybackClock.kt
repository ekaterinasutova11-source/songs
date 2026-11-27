package ru.sadzvuka.songs

/** Translate rendered PCM beats to the AudioTrack playback head, never write time. */
class MetronomePlaybackClock {
    data class Beat(val number: Int, val frame: Long)
    private val pending = java.util.ArrayDeque<Beat>()
    private var origin = 0L
    private var previousHead = 0L
    private var wraps = 0L

    fun enqueue(number: Int, frame: Long) { pending.addLast(Beat(number, frame)) }

    fun reset(pcmFrame: Long) {
        pending.clear()
        origin = pcmFrame
        previousHead = 0
        wraps = 0
    }

    fun advance(playbackHead: Int): Beat? {
        val head = playbackHead.toLong() and 0xffffffffL
        if (head < previousHead) wraps += 1L shl 32
        previousHead = head
        return advancePresented(wraps + head)
    }

    fun advancePresented(presentedFrames: Long): Beat? {
        val played = origin + presentedFrames
        var current: Beat? = null
        // At head zero no sample has played yet, including the beat at frame 0.
        // If UI delivery stalls, show only the latest audible beat, not a burst.
        while (pending.isNotEmpty() && pending.first.frame < played) {
            current = pending.removeFirst()
        }
        return current
    }
}
