/// Russian count forms: 11–14 always take the plural, including 111–114.
String russianPlural(int count, String one, String few, String many) {
  final value = count.abs();
  final lastHundred = value % 100;
  if (lastHundred >= 11 && lastHundred <= 14) return many;
  return switch (value % 10) {
    1 => one,
    2 || 3 || 4 => few,
    _ => many,
  };
}

String songCount(int count) =>
    '$count ${russianPlural(count, 'песня', 'песни', 'песен')}';

String audioTrackCount(int count) =>
    '$count ${russianPlural(count, 'аудиодорожка', 'аудиодорожки', 'аудиодорожек')}';
