import 'package:flutter_test/flutter_test.dart';
import 'package:songs/russian_counts.dart';

void main() {
  const expected = {
    0: 'песен',
    1: 'песня',
    2: 'песни',
    4: 'песни',
    5: 'песен',
    11: 'песен',
    14: 'песен',
    21: 'песня',
    22: 'песни',
    25: 'песен',
    101: 'песня',
    111: 'песен',
    112: 'песен',
    114: 'песен',
  };
  for (final entry in expected.entries) {
    test('${entry.key} songs use ${entry.value}', () {
      expect(songCount(entry.key), '${entry.key} ${entry.value}');
    });
  }
  test('audio track counters share the same count rules', () {
    expect(audioTrackCount(1), '1 аудиодорожка');
    expect(audioTrackCount(2), '2 аудиодорожки');
    expect(audioTrackCount(5), '5 аудиодорожек');
    expect(audioTrackCount(112), '112 аудиодорожек');
  });
}
