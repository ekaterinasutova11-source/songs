package ru.sadzvuka.songs

import kotlin.math.*

data class DrumPattern(
    val id: String, val name: String, val steps: Int, val subdivisions: Int,
    val hits: Map<String, Set<Int>>, val levels: Map<String, Double>
)

data class MetronomeSettings(
    val bpm: Int = 80, val beats: Int = 4,
    val activeBeats: List<Boolean> = List(4) { true },
    val volume: Double = 0.6, val accent: Boolean = true,
    val pattern: String = "click", val isTeacher: Boolean = false,
    val effectiveBpm: Double? = null, val phaseBeats: Double = 0.0,
    val phaseRevision: Long = 0, val phaseAtNanos: Long = 0,
    val trackBeats: List<Double> = emptyList(), val trackPosition: Double = 0.0, val playbackSpeed: Double = 1.0
) {
    init {
        require(bpm in 21..399 && beats in 1..12)
        require(activeBeats.size == beats)
        require(volume.isFinite() && volume in 0.0..1.0)
        require(DrumPatterns.all.containsKey(pattern))
        require(isTeacher || pattern == "click")
        require(effectiveBpm == null || (effectiveBpm.isFinite() && effectiveBpm in 10.5..598.5))
        require(trackBeats.size <= 20000 && trackBeats.all { it.isFinite() && it >= 0 } && trackBeats.zipWithNext().all { it.second > it.first })
        require(trackPosition.isFinite() && trackPosition >= 0 && playbackSpeed.isFinite() && playbackSpeed in 0.5..1.5)
        require(phaseBeats.isFinite() && abs(phaseBeats) <= 100000000 && phaseRevision >= 0)
    }
    val rhythm: DrumPattern get() = DrumPatterns.all.getValue(pattern)
    val clockBpm: Double get() = effectiveBpm ?: bpm.toDouble()

    fun alignedAt(nowNanos: Long): MetronomeSettings {
        // Standalone starts on beat one when audio is ready. Service startup
        // latency is not elapsed music time (ceil would skip the first beat).
        if (effectiveBpm == null || phaseRevision == 0L || phaseAtNanos <= 0) return this
        val elapsed = max(0.0, (nowNanos - phaseAtNanos) / 1_000_000_000.0)
        return copy(phaseBeats = phaseBeats + elapsed * clockBpm / 60.0,
            trackPosition = trackPosition + elapsed * playbackSpeed)
    }
}

/** Pure PCM clock. UI timers, method-channel latency and song position cannot
 * move a beat. Fractional frame deadlines prevent cumulative rounding drift. */
class MetronomePcm(initial: MetronomeSettings, val sampleRate: Int = 48000) {
    var settings = initial
        private set
    var frame: Long = 0
        private set
    private var step: Long = 0
    private var nextFrame = 0.0
    private var anchorFrame = 0L
    private var anchorPosition = 0.0
    private val voices = mutableListOf<Voice>()
    private val samples = VoiceSynth(sampleRate)
    var onBeat: ((beat: Int, frame: Long) -> Unit)? = null
    var onHit: ((voice: String, frame: Long) -> Unit)? = null

    init { if (initial.phaseRevision > 0) rephase(initial.phaseBeats) }

    private fun period(config: MetronomeSettings) =
        sampleRate * 60.0 / config.clockBpm / config.rhythm.subdivisions

    private fun rephase(phase: Double) {
        if (settings.trackBeats.size >= 2) {
            anchorFrame = frame
            anchorPosition = settings.trackPosition
            var low = 0
            var high = settings.trackBeats.size
            while (low < high) { val mid = (low + high) / 2; if (settings.trackBeats[mid] < anchorPosition) low = mid + 1 else high = mid }
            step = max(0, low - 1).toLong() * settings.rhythm.subdivisions
            while (gridTime(step) < anchorPosition - 1e-8) step++
            nextFrame = gridFrame(step)
            voices.clear()
            return
        }
        val fractionalStep = phase * settings.rhythm.subdivisions
        step = max(0L, ceil(fractionalStep - 1e-9).toLong())
        nextFrame = frame + (step - fractionalStep) * period(settings)
        voices.clear()
    }

    private fun gridTime(value: Long): Double {
        val grid = settings.trackBeats
        val subdivisions = settings.rhythm.subdivisions
        val beat = (value / subdivisions).toInt()
        val fraction = (value % subdivisions).toDouble() / subdivisions
        val interval = if (beat < grid.lastIndex) grid[beat + 1] - grid[beat] else grid.last() - grid[grid.lastIndex - 1]
        val start = if (beat <= grid.lastIndex) grid[beat] else grid.last() + (beat - grid.lastIndex) * interval
        return start + fraction * interval
    }
    private fun gridFrame(value: Long) = anchorFrame + (gridTime(value) - anchorPosition) * sampleRate / settings.playbackSpeed

    fun update(value: MetronomeSettings) {
        if (value == settings) return
        val old = settings
        val oldPeriod = period(old)
        settings = value
        if (value.phaseRevision != old.phaseRevision) {
            rephase(value.phaseBeats)
        } else if (value.pattern != old.pattern && value.trackBeats.size >= 2) {
            settings = value.copy(trackPosition = anchorPosition + (frame - anchorFrame).toDouble() / sampleRate * old.playbackSpeed)
            rephase(value.phaseBeats)
        } else if (value.pattern != old.pattern) {
            step = 0
            nextFrame = frame + period(value)
            voices.clear()
        } else if (value.clockBpm != old.clockBpm) {
            val phaseRemaining = ((nextFrame - frame) / oldPeriod).coerceIn(0.0, 1.0)
            nextFrame = frame + phaseRemaining * period(value)
        }
    }

    fun render(output: ShortArray) {
        for (index in output.indices) {
            if (frame.toDouble() + 1e-7 >= nextFrame) {
                trigger()
                step++
                if (settings.trackBeats.size >= 2) nextFrame = gridFrame(step) else nextFrame += period(settings)
            }
            var mix = 0.0
            var voiceIndex = voices.lastIndex
            while (voiceIndex >= 0) {
                val voice = voices[voiceIndex]
                mix += voice.samples[voice.position++] * voice.level
                if (voice.position >= voice.samples.size) voices.removeAt(voiceIndex)
                voiceIndex--
            }
            output[index] = (tanh(mix * settings.volume * (1.0 + 3.0 * settings.volume * settings.volume)) * 30000).roundToInt().toShort()
            frame++
        }
    }

    private fun trigger() {
        val pattern = settings.rhythm
        val beat = ((step / pattern.subdivisions) % settings.beats).toInt()
        if (step % pattern.subdivisions == 0L) onBeat?.invoke(beat + 1, frame)
        // Muting a beat silences its subdivisions; the sample clock keeps going.
        if (!settings.activeBeats[beat]) {
            if (step % pattern.subdivisions == 0L) voices.clear()
            return
        }
        if (pattern.id == "click") {
            add(if (settings.accent && beat == 0) "accent" else "click", 0.7)
        } else {
            val position = (step % pattern.steps).toInt()
            val velocity = if (position % pattern.subdivisions != 0) 0.65
                else if (settings.accent && beat == 0) 1.18 else 1.0
            for ((name, hits) in pattern.hits) {
                if (position in hits) add(name, velocity * (pattern.levels[name] ?: 1.0))
            }
        }
    }

    private fun add(name: String, level: Double) {
        voices.add(Voice(samples.get(name), level))
        onHit?.invoke(name, frame)
    }
    private data class Voice(val samples: DoubleArray, val level: Double, var position: Int = 0)
}

/** Deterministic original sounds: pitched oscillators, filtered noise and envelopes. */
private class VoiceSynth(private val rate: Int) {
    private val cache = mutableMapOf<String, DoubleArray>()
    private data class Spec(val duration: Double, val level: Double, val start: Double,
        val end: Double = start, val waveform: String = "sine", val noise: Boolean = false)
    private val specs = mapOf(
        "click" to Spec(.04, .65, 880.0), "accent" to Spec(.04, .75, 1320.0),
        "kick" to Spec(.22, .8, 145.0, 45.0),
        "rim" to Spec(.04, .22, 650.0, 300.0, "triangle"),
        "tomhigh" to Spec(.18, .48, 260.0, 130.0),
        "tomlow" to Spec(.28, .55, 150.0, 70.0),
        "congahigh" to Spec(.095, .3, 520.0, 260.0, "triangle"),
        "congalow" to Spec(.16, .4, 330.0, 160.0),
        "cowbell" to Spec(.065, .055, 830.0, 800.0, "square"),
        "snare" to Spec(.15, .3, 1800.0, noise = true),
        "ghost" to Spec(.07, .065, 1800.0, noise = true),
        "clap" to Spec(.16, .28, 1200.0, noise = true),
        "hat" to Spec(.05, .12, 7000.0, noise = true),
        "openhat" to Spec(.23, .13, 6500.0, noise = true),
        "ride" to Spec(.32, .09, 8500.0, noise = true),
        "shaker" to Spec(.05, .08, 4500.0, noise = true)
    )

    init { specs.keys.forEach { get(it) } }

    fun get(name: String): DoubleArray = cache.getOrPut(name) {
        val spec = specs.getValue(name)
        val result = DoubleArray((rate * spec.duration).toInt())
        var phase = 0.0
        var seed = 137
        val filter = NoiseFilter(spec.start, rate, name == "hat" || name == "openhat")
        for (i in result.indices) {
            val t = i.toDouble() / rate
            val frequency = spec.start * (spec.end / spec.start).pow(t / spec.duration)
            phase += 2 * PI * frequency / rate
            val raw = if (spec.noise) {
                seed = seed xor (seed shl 13)
                seed = seed xor (seed ushr 17)
                seed = seed xor (seed shl 5)
                filter.next(seed.toDouble() / Int.MAX_VALUE)
            } else when (spec.waveform) {
                "triangle" -> 2.0 / PI * asin(sin(phase))
                "square" -> if (sin(phase) >= 0) 1.0 else -1.0
                else -> sin(phase)
            }
            val attack = min(1.0, t / .002)
            var envelope = attack * exp(-7 * t / spec.duration)
            if (name == "clap") {
                for (offset in doubleArrayOf(.012, .024)) {
                    if (t >= offset) envelope += .8 * exp(-100 * (t - offset))
                }
            }
            result[i] = raw * envelope * spec.level
        }
        result
    }

    private class NoiseFilter(frequency: Double, rate: Int, highPass: Boolean) {
        private val omega = 2 * PI * frequency / rate
        private val alpha = sin(omega) / (2 * .7)
        private val a0 = 1 + alpha
        private val b0 = if (highPass) (1 + cos(omega)) / 2 / a0 else alpha / a0
        private val b1 = if (highPass) -(1 + cos(omega)) / a0 else 0.0
        private val b2 = if (highPass) b0 else -alpha / a0
        private val a1 = -2 * cos(omega) / a0
        private val a2 = (1 - alpha) / a0
        private var x1 = 0.0; private var x2 = 0.0
        private var y1 = 0.0; private var y2 = 0.0
        fun next(input: Double): Double {
            val y = b0 * input + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
            x2 = x1; x1 = input; y2 = y1; y1 = y
            return y
        }
    }
}
