import 'dart:async';

import 'package:flutter_test/flutter_test.dart';
import 'package:songs/metronome_controller.dart';

class PhaseBackend implements MetronomeBackend {
  final bus = StreamController<Map<String, dynamic>>.broadcast(sync: true);
  MetronomeSettings? config;
  int starts = 0, updates = 0, stops = 0, generation = 0;
  bool running = false;
  @override
  Stream<Map<String, dynamic>> get events => bus.stream;
  Map<String, dynamic> get snapshot => {
    'running': running,
    'generation': generation,
    'beat': 0,
    'pattern': config?.pattern ?? 'click',
    'linked': config?.effectiveBpm != null,
    'phaseRevision': config?.phaseRevision ?? 0,
  };
  @override
  Future<Map<String, dynamic>> state() async => snapshot;
  @override
  Future<Map<String, dynamic>> start(MetronomeSettings settings) async {
    config = settings;
    starts++;
    running = true;
    generation++;
    return snapshot;
  }

  @override
  Future<Map<String, dynamic>> update(MetronomeSettings settings) async {
    config = settings;
    updates++;
    return snapshot;
  }

  @override
  Future<void> stop() async {
    stops++;
    running = false;
    generation++;
    bus.add(snapshot);
  }
}

void main() {
  test('restoring a running standalone clock preserves its revision on volume changes', () async {
    final backend = PhaseBackend();
    backend.config = MetronomeSettings(phaseRevision: 42);
    backend.running = true;
    final controller = MetronomeController(backend: backend);
    try {
      await controller.initialize();
      controller.setVolume(.4);
      await Future<void>.delayed(Duration.zero);
      expect(backend.config!.phaseRevision, 42);
      expect(backend.starts, 0);
    } finally {
      controller.dispose();
      await backend.bus.close();
    }
  });
  test('a recreated controller drops stale linked phase while standalone starts begin now', () async {
    final backend = PhaseBackend();
    backend.config = MetronomeSettings(
      effectiveBpm: 120,
      phaseBeats: 15.5,
      phaseRevision: 9,
    );
    backend.running = true;
    final controller = MetronomeController(backend: backend);
    try {
      await controller.initialize();
      expect(controller.isRunning, false);
      expect(backend.stops, 1);
      await controller.start();
      expect(backend.config!.effectiveBpm, isNull);
      expect(backend.config!.phaseBeats, 0);
      final revision = backend.config!.phaseRevision;
      await controller.stop();
      await controller.start();
      expect(backend.config!.phaseRevision, greaterThan(revision));
    } finally {
      controller.dispose();
      await backend.bus.close();
    }
  });
  test('saved web tempo boundaries and half/double speeds remain exact', () {
    expect(MetronomeSettings(bpm: 21, effectiveBpm: 10.5).bpm, 21);
    expect(
      MetronomeSettings(bpm: 399, effectiveBpm: 598.5).effectiveBpm,
      598.5,
    );
    expect(() => MetronomeSettings(bpm: 20), throwsArgumentError);
    expect(() => MetronomeSettings(bpm: 400), throwsArgumentError);
    expect(() => MetronomeSettings(effectiveBpm: 10.49), throwsArgumentError);
    expect(() => MetronomeSettings(effectiveBpm: 598.51), throwsArgumentError);
  });
  test('track speed and phase are runtime values; seek resets only explicit revision', () async {
    final backend = PhaseBackend();
    final clock = MetronomeController(initialBpm: 137, backend: backend);
    try {
      await clock.syncToPlayer(
        position: 1.25,
        offset: .25,
        speed: .75,
        playing: true,
      );
      expect(clock.bpm, 137);
      expect(clock.effectiveBpm, 102.75);
      expect(backend.config!.phaseBeats, closeTo(137 / 60, 1e-9));
      final revision = backend.config!.phaseRevision;
      clock.setVolume(.4);
      await Future<void>.delayed(Duration.zero);
      expect(backend.config!.phaseRevision, revision);
      await clock.syncToPlayer(
        position: 2,
        speed: .75,
        offset: .25,
        playing: true,
      );
      expect(backend.config!.phaseRevision, revision);
      await clock.syncToPlayer(
        position: 10,
        speed: .75,
        offset: .25,
        playing: true,
        discontinuity: true,
      );
      expect(backend.config!.phaseRevision, greaterThan(revision));
      await clock.syncToPlayer(
        position: 10,
        speed: .75,
        offset: .25,
        playing: false,
      );
      expect(clock.isRunning, false);
      await clock.syncToPlayer(
        position: 10,
        speed: 1.5,
        offset: .25,
        playing: true,
      );
      expect(clock.effectiveBpm, 205.5);
      await clock.unlinkFromPlayer();
      expect(clock.effectiveBpm, 137);
      expect(clock.settings.effectiveBpm, isNull);
      expect(clock.isRunning, false);
    } finally {
      clock.dispose();
      await backend.bus.close();
    }
  });

  test('align-now changes phase revision and keeps BPM', () async {
    final backend = PhaseBackend();
    final controller = MetronomeController(initialBpm: 93, backend: backend);
    try {
      await controller.start();
      final revision = backend.config!.phaseRevision;
      await controller.alignNow();
      await Future<void>.delayed(Duration.zero);
      expect(controller.bpm, 93);
      expect(backend.config!.phaseBeats, 0);
      expect(backend.config!.phaseRevision, greaterThan(revision));
      expect(backend.starts, 1);
    } finally {
      controller.dispose();
      await backend.bus.close();
    }
  });
}
