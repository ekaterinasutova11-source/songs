package ru.sadzvuka.songs

import org.junit.Assert.*
import org.junit.Test

class MetronomePlaybackClockTest {
    @Test fun presentationPositionWaitsForOutputLatencyAndDoesNotRepeatBeats() {
        val clock = MetronomePlaybackClock()
        clock.enqueue(1, 0)
        clock.enqueue(2, 24000)
        assertNull(clock.advancePresented(0))
        assertEquals(1, clock.advancePresented(1)!!.number)
        assertNull(clock.advancePresented(24000))
        assertEquals(2, clock.advancePresented(24001)!!.number)
        assertNull(clock.advancePresented(24001))
    }

    @Test fun bufferedAccentIsShownOnOneOnlyWhenItsAudioPlays() {
        val settings = MetronomeSettings(bpm = 399)
        val pcm = MetronomePcm(settings)
        val clock = MetronomePlaybackClock()
        val accents = mutableListOf<Long>()
        pcm.onBeat = { beat, frame -> clock.enqueue(beat, frame) }
        pcm.onHit = { name, frame -> if (name == "accent") accents.add(frame) }
        // Queue over a whole bar before any sound reaches the device.
        pcm.render(ShortArray(48000))
        assertNull(clock.advance(0))
        val period = 48000.0 * 60 / 399
        for (i in 0..6) {
            val frame = kotlin.math.ceil(i * period - 1e-7).toLong()
            assertNull(clock.advance(frame.toInt()))
            val beat = clock.advance((frame + 1).toInt())!!
            assertEquals(i % 4 + 1, beat.number)
            assertEquals(frame, beat.frame)
            assertEquals(beat.number == 1, frame in accents)
        }
    }

    @Test fun flushDropsQueuedBeatsAndMapsResetDeviceHeadToPcmFrame() {
        val clock = MetronomePlaybackClock()
        clock.enqueue(4, 24000)
        clock.reset(30000)
        clock.enqueue(1, 30000)
        assertNull(clock.advance(0))
        assertEquals(MetronomePlaybackClock.Beat(1, 30000), clock.advance(1))
        assertNull(clock.advance(48000))
    }

    @Test fun latePollShowsLatestBeatAndUnsignedHeadWrapKeepsCounting() {
        val clock = MetronomePlaybackClock()
        clock.enqueue(1, 0)
        clock.enqueue(2, 100)
        clock.enqueue(3, 200)
        assertEquals(3, clock.advance(250)!!.number)
        assertNull(clock.advance(-1))
        clock.enqueue(4, 1L shl 32)
        assertEquals(4, clock.advance(1)!!.number)
        assertNull(clock.advance(2))
    }

    @Test fun serviceStartupDelayNeverSkipsStandaloneFirstAccent() {
        for (delay in listOf(1L, 250_000_000L, 900_000_000L)) {
            val settings = MetronomeSettings(bpm = 399, phaseRevision = 1,
                phaseAtNanos = 1000)
            val pcm = MetronomePcm(settings.alignedAt(1000 + delay))
            val beats = mutableListOf<Int>()
            val hits = mutableListOf<String>()
            pcm.onBeat = { beat, _ -> beats.add(beat) }
            pcm.onHit = { name, _ -> hits.add(name) }
            pcm.render(ShortArray(480))
            assertEquals(listOf(1), beats)
            assertEquals(listOf("accent"), hits)
        }
    }

    @Test fun linkedPlaybackStillCompensatesServiceStartupDelay() {
        val aligned = MetronomeSettings(bpm = 120, effectiveBpm = 150.0,
            phaseRevision = 1, phaseAtNanos = 1000,
            trackPosition = 3.0, playbackSpeed = 1.25).alignedAt(200_001_000)
        assertEquals(.5, aligned.phaseBeats, 1e-9)
        assertEquals(3.25, aligned.trackPosition, 1e-9)
    }
}
