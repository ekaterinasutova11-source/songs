package ru.sadzvuka.songs

import org.junit.Assert.*
import org.junit.Test
import kotlin.math.abs

class MetronomePcmTest {
    private fun render(core: MetronomePcm, count: Int) {
        var left = count
        while (left > 0) {
            val size = minOf(480, left)
            core.render(ShortArray(size))
            left -= size
        }
    }

    @Test fun variableBeatGridFollowsTheActualRecordingAndPlaybackSpeed() {
        val core = MetronomePcm(MetronomeSettings(bpm = 120, effectiveBpm = 150.0,
            phaseRevision = 1, trackBeats = listOf(0.0, 0.5, 1.1, 1.8),
            trackPosition = 0.25, playbackSpeed = 1.25))
        val hits = mutableListOf<Long>()
        core.onBeat = { _, frame -> hits.add(frame) }
        render(core, 48000 * 2)
        val expected = listOf(9600.0, 32640.0, 59520.0)
        expected.forEachIndexed { i, frame -> assertTrue(abs(hits[i] - frame) <= 1.00001) }
    }

    @Test fun sampleClockHasLessThanOneFrameErrorAfterThreeMinutes() {
        val core = MetronomePcm(MetronomeSettings(bpm = 137))
        val frames = mutableListOf<Long>()
        core.onBeat = { _, frame -> frames.add(frame) }
        render(core, 48000 * 180)
        assertTrue(frames.size > 400)
        frames.forEachIndexed { index, frame ->
            val ideal = index * 48000.0 * 60 / 137
            assertTrue("sample drift at $index: $frame vs $ideal", abs(frame - ideal) <= 1.00001)
        }
    }

    @Test fun mutedBeatsKeepTheirTimeAndCount() {
        val core = MetronomePcm(MetronomeSettings(bpm = 120,
            activeBeats = listOf(true, false, true, false)))
        val hits = mutableListOf<Long>()
        val beats = mutableListOf<Int>()
        core.onHit = { _, frame -> hits.add(frame) }
        core.onBeat = { beat, _ -> beats.add(beat) }
        render(core, 48000 * 3)
        assertEquals(listOf(0L, 48000L, 96000L), hits)
        assertEquals(listOf(1, 2, 3, 4, 1, 2), beats)
    }

    @Test fun tempoChangePreservesTheFractionOfTheCurrentInterval() {
        val core = MetronomePcm(MetronomeSettings(bpm = 120))
        val hits = mutableListOf<Long>()
        core.onHit = { _, frame -> hits.add(frame) }
        render(core, 12000)
        core.update(MetronomeSettings(bpm = 60))
        render(core, 24001)
        assertEquals(listOf(0L, 36000L), hits)
    }

    @Test fun allWebRhythmsHaveValidHitsAndSynthesizeAudiblePcm() {
        assertEquals(setOf("click", "pop", "soft", "rock", "hiphop", "waltz", "funk",
            "latin", "breakbeat", "shuffle", "popfill", "rockfill"), DrumPatterns.all.keys)
        for ((id, pattern) in DrumPatterns.all) {
            assertTrue(pattern.steps > 0)
            assertTrue(pattern.subdivisions in 1..4)
            pattern.hits.values.flatten().forEach { assertTrue(it in 0 until pattern.steps) }
            val core = MetronomePcm(MetronomeSettings(pattern = id, isTeacher = true))
            val pcm = ShortArray(48000)
            core.render(pcm)
            assertTrue("silent rhythm $id", pcm.any { it.toInt() != 0 })
            assertTrue(pcm.all { abs(it.toInt()) <= 30000 })
        }
    }

    @Test fun louderUpperRangeKeepsQuietModesAndNeverOverflowsPcm() {
        fun energy(volume: Double): Double {
            val pcm = ShortArray(48000)
            MetronomePcm(MetronomeSettings(volume = volume)).render(pcm)
            assertTrue(pcm.all { abs(it.toInt()) <= 30000 })
            return pcm.sumOf { it.toDouble() * it.toDouble() }
        }
        val quiet = energy(0.05)
        val medium = energy(0.5)
        val loud = energy(1.0)
        assertEquals(0.0, energy(0.0), 0.0)
        assertTrue(quiet < medium / 20)
        assertTrue(loud > medium * 1.3)
    }

    @Test fun popPositionsMatchTheWebsite() {
        val core = MetronomePcm(MetronomeSettings(bpm = 120, pattern = "pop", isTeacher = true))
        val kick = mutableListOf<Long>()
        val snare = mutableListOf<Long>()
        core.onHit = { name, frame ->
            if (name == "kick") kick.add(frame)
            if (name == "snare") snare.add(frame)
        }
        render(core, 96000)
        assertEquals(listOf(0L, 48000L), kick)
        assertEquals(listOf(24000L, 72000L), snare)
    }

    @Test fun settingsRejectUnknownPatternsPupilDrumsAndInvalidMasks() {
        for (factory in listOf(
            { MetronomeSettings(pattern = "pop") },
            { MetronomeSettings(pattern = "unknown", isTeacher = true) },
            { MetronomeSettings(beats = 13) },
            { MetronomeSettings(activeBeats = listOf(true)) },
            { MetronomeSettings(volume = Double.NaN) }
        )) {
            try { factory(); fail("invalid settings accepted") } catch (_: IllegalArgumentException) { }
        }
    }

    @Test fun linkedFractionalTempoKeepsBaseSettingsAndHasNoAccumulatedDrift() {
        val config = MetronomeSettings(bpm = 137, effectiveBpm = 102.75,
            phaseBeats = 2.25, phaseRevision = 1)
        assertEquals(137, config.bpm)
        val core = MetronomePcm(config)
        val frames = mutableListOf<Long>()
        val beatNumbers = mutableListOf<Int>()
        core.onBeat = { beat, frame -> beatNumbers.add(beat); frames.add(frame) }
        render(core, 48000 * 180)
        assertEquals(4, beatNumbers.first())
        frames.forEachIndexed { index, frame ->
            val ideal = (index + .75) * 48000.0 * 60 / 102.75
            assertTrue("fractional phase drift at $index", abs(frame - ideal) <= 1.00001)
        }
    }

    @Test fun validSavedTempoBoundariesAndRuntimeSpeedDoNotClamp() {
        assertEquals(10.5, MetronomeSettings(bpm = 21, effectiveBpm = 10.5).clockBpm, 0.0)
        assertEquals(598.5, MetronomeSettings(bpm = 399, effectiveBpm = 598.5).clockBpm, 0.0)
        for (bpm in listOf(20, 400)) {
            try { MetronomeSettings(bpm = bpm); fail("out of API range BPM accepted") }
            catch (_: IllegalArgumentException) { }
        }
    }

    @Test fun songOffsetWaitsBeforeFirstBeatAndVolumeChangesNeverRephase() {
        val config = MetronomeSettings(bpm = 120, effectiveBpm = 120.0,
            phaseBeats = -.2, phaseRevision = 1)
        val core = MetronomePcm(config)
        val frames = mutableListOf<Long>()
        core.onBeat = { _, frame -> frames.add(frame) }
        render(core, 2400)
        assertTrue(frames.isEmpty())
        core.update(config.copy(volume = .4))
        render(core, 26401)
        assertEquals(listOf(4800L, 28800L), frames)
    }

    @Test fun explicitSeekDropsOldVoiceAndPhaseResetStartsImmediatelyWithoutChangingTempo() {
        val original = MetronomeSettings(bpm = 120, phaseRevision = 1)
        val core = MetronomePcm(original)
        render(core, 96)
        core.update(original.copy(phaseBeats = 1.5, phaseRevision = 2))
        val silence = ShortArray(100)
        core.render(silence)
        assertTrue(silence.all { it.toInt() == 0 })
        val frames = mutableListOf<Long>()
        core.onBeat = { _, frame -> frames.add(frame) }
        core.update(original.copy(phaseRevision = 3))
        render(core, 1)
        assertEquals(listOf(196L), frames)
        assertEquals(120, core.settings.bpm)
    }
}
