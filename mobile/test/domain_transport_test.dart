import 'dart:convert';
import 'dart:typed_data';

import 'package:flutter/foundation.dart' show debugPrint;

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:songs/data.dart';

void main() {
  const session = Session(key: 'synthetic-access-key', mode: 't');
  test(
    'optional transport diagnostics expose stages without private request data',
    () async {
      final messages = <String>[];
      final previous = debugPrint;
      debugPrint = (String? message, {int? wrapWidth}) {
        messages.add(message ?? '');
      };
      final api = SongsApi(
        client: MockClient(
          (request) async => http.Response(
            jsonEncode({
              'href':
                  'https://135.106.183.211/media?token=synthetic-private-token',
            }),
            200,
          ),
        ),
      );
      try {
        await api.mediaUrl(
          session,
          'synthetic-private-folder',
          'synthetic-private-filename.mp3',
        );
        final logged = messages.join('\n');
        expect(logged.contains(session.key), isFalse);
        for (final private in [
          'synthetic-private-token',
          'synthetic-private-folder',
          'synthetic-private-filename',
          'https://',
          '?token=',
        ]) {
          expect(logged.contains(private), isFalse);
        }
        if (const bool.fromEnvironment('SONGS_TRANSPORT_DIAGNOSTICS')) {
          expect(logged.contains('stage=start'), isTrue);
          expect(logged.contains('stage=headers status=200'), isTrue);
          expect(logged.contains('stage=complete status=200'), isTrue);
          expect(logged.contains('host=sadzvuka.ru'), isTrue);
        } else {
          expect(messages, isEmpty);
        }
      } finally {
        api.close();
        debugPrint = previous;
      }
    },
  );
  test(
    'legacy personal links survive while API and signed audio use domain HTTPS',
    () async {
      final requests = <http.Request>[];
      final api = SongsApi(
        client: MockClient((request) async {
          requests.add(request);
          return http.Response(
            jsonEncode({
              'href': 'https://135.106.183.211/media?token=a%2Fb.C%3D&x=1+2',
            }),
            200,
          );
        }),
      );
      try {
        expect(
          Session.parse('https://135.106.183.211/#/t/synthetic-access-key').key,
          session.key,
        );
        final uri = await api.mediaUrl(
          session,
          'synthetic-folder',
          'synthetic.mp3',
        );
        expect(requests.single.url.toString(), 'https://sadzvuka.ru/api');
        expect(requests.single.followRedirects, isFalse);
        expect(
          uri.toString(),
          'https://sadzvuka.ru/media?token=a%2Fb.C%3D&x=1+2',
        );
        expect(jsonDecode(requests.single.body)['key'], session.key);
      } finally {
        api.close();
      }
    },
  );
  test('upload and rendered media use the same canonical host without redirecting private data', () async {
    final requests = <http.Request>[];
    final api = SongsApi(
      client: MockClient((request) async {
        requests.add(request);
        if (request.method == 'POST') {
          final action = jsonDecode(request.body)['action'];
          final route = action == 'uploadUrl' ? 'upload' : 'rendered';
          return http.Response(
            jsonEncode({
              'href': 'https://135.106.183.211/$route?token=local-synthetic',
            }),
            200,
          );
        }
        return request.method == 'PUT'
            ? http.Response('{}', 200)
            : http.Response.bytes([1, 2, 3], 200);
      }),
    );
    try {
      await api.upload(
        session,
        'synthetic-folder',
        'synthetic.mp3',
        Uint8List.fromList([1]),
      );
      final rendered = await api.renderAudio(
        session,
        'synthetic-folder',
        'synthetic.mp3',
        2,
        1,
      );
      expect(
        rendered['href'],
        'https://sadzvuka.ru/rendered?token=local-synthetic',
      );
      expect(
        await api.downloadRendered(
          Uri.parse('https://135.106.183.211/rendered?token=local-synthetic'),
        ),
        [1, 2, 3],
      );
      expect(
        requests.every(
          (r) => r.url.origin == serverOrigin && !r.followRedirects,
        ),
        isTrue,
      );
    } finally {
      api.close();
    }
  });
  test('canonicalization rejects foreign, insecure, credentialed, fragmented or unrelated tickets', () {
    for (final input in [
      'http://135.106.183.211/media?token=x',
      'https://evil.example/media?token=x',
      'https://sadzvuka.ru.evil/media?token=x',
      'https://sadzvuka.ru:444/media?token=x',
      'https://user@sadzvuka.ru/media?token=x',
      'https://sadzvuka.ru/media?token=x#private',
      'https://sadzvuka.ru/api?token=x',
      'https://sadzvuka.ru/media',
    ]) {
      expect(
        canonicalMaterialUri(Uri.tryParse(input), {'/media'}),
        isNull,
        reason: input,
      );
    }
  });
}
