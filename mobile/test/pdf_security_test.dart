import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:flutter_test/flutter_test.dart';
import 'package:songs/pdf_cache.dart';

void main() {
  late Directory temporary;
  late PdfPreviewStore store;
  setUp(() async {
    temporary = await Directory.systemTemp.createTemp('songs-pdf-security-');
    store = PdfPreviewStore(temporaryDirectory: () async => temporary);
  });
  tearDown(() async {
    await store.clear();
    if (await temporary.exists()) await temporary.delete(recursive: true);
  });
  test(
    'managed preview closes native document before deleting only its own file',
    () async {
      final preserved = File('${temporary.path}/download.pdf');
      await preserved.writeAsString('user download');
      final lease = store.acquire();
      String? opened;
      bool closed = false;
      await lease.open<String>(
        download: () async => Uint8List.fromList([37, 80, 68, 70]),
        openFile: (path) async {
          opened = path;
          expect(await File(path).exists(), isTrue);
          return path;
        },
        closeResource: (path) async {
          expect(await File(path).exists(), isTrue);
          closed = true;
        },
      );
      await lease.close();
      await lease.close();
      expect(closed, isTrue);
      expect(await File(opened!).exists(), isFalse);
      expect(await preserved.exists(), isTrue);
    },
  );
  test('logout while downloading never opens or writes a late PDF', () async {
    final bytes = Completer<Uint8List>();
    final lease = store.acquire();
    var opens = 0;
    final operation = lease.open<String>(
      download: () => bytes.future,
      openFile: (path) async {
        opens++;
        return path;
      },
      closeResource: (_) async {},
    );
    final expected = expectLater(
      operation,
      throwsA(isA<PdfPreviewCancelled>()),
    );
    final clearing = store.clear();
    bytes.complete(Uint8List(12));
    await expected;
    await clearing;
    expect(opens, 0);
    expect(await temporary.list().toList(), isEmpty);
  });
  test(
    'logout during native open closes the late resource and deletes preview',
    () async {
      final native = Completer<String>();
      final requested = Completer<void>();
      final lease = store.acquire();
      String? file;
      var closes = 0;
      final operation = lease.open<String>(
        download: () async => Uint8List(12),
        openFile: (path) {
          file = path;
          requested.complete();
          return native.future;
        },
        closeResource: (_) async {
          closes++;
        },
      );
      final expected = expectLater(
        operation,
        throwsA(isA<PdfPreviewCancelled>()),
      );
      await requested.future;
      final clearing = store.clear();
      native.complete('document');
      await expected;
      await clearing;
      expect(closes, 1);
      expect(await File(file!).exists(), isFalse);
    },
  );
  test('native failure still removes the managed file', () async {
    final lease = store.acquire();
    String? file;
    await expectLater(
      lease.open<String>(
        download: () async => Uint8List(12),
        openFile: (path) async {
          file = path;
          throw StateError('synthetic failure');
        },
        closeResource: (_) async {},
      ),
      throwsStateError,
    );
    await lease.close();
    expect(await File(file!).exists(), isFalse);
  });
  test('viewer detaches pages before document closes', () async {
    final events = <String>[];
    final detach = Completer<void>();
    final lease = store.acquire(
      beforeClose: () async {
        events.add('detach');
        await detach.future;
        events.add('pages closed');
      },
    );
    await lease.open<String>(
      download: () async => Uint8List(12),
      openFile: (path) async => path,
      closeResource: (_) async {
        events.add('document closed');
      },
    );
    final closing = lease.close();
    await Future<void>.delayed(Duration.zero);
    expect(events, ['detach']);
    detach.complete();
    await closing;
    expect(events, ['detach', 'pages closed', 'document closed']);
  });
  test(
    'startup cleans interrupted previews and exact legacy pdfx pattern only',
    () async {
      final stale = Directory('${temporary.path}/songs-pdf-preview/old');
      await stale.create(recursive: true);
      await File('${stale.path}/document.pdf').writeAsString('stale');
      final legacy = File('${temporary.path}/${'a' * 32}.pdf');
      await legacy.writeAsString('old pdfx');
      final unrelated = File('${temporary.path}/keep.pdf');
      await unrelated.writeAsString('other');
      final nested = Directory('${temporary.path}/other');
      await nested.create();
      final nestedPdf = File('${nested.path}/${'b' * 32}.pdf');
      await nestedPdf.writeAsString('other');
      await store.initialize(cleanLegacyAndroid: true);
      expect(await legacy.exists(), isFalse);
      expect(await stale.exists(), isFalse);
      expect(await unrelated.exists(), isTrue);
      expect(await nestedPdf.exists(), isTrue);
    },
  );
  test('clearing an old session cannot delete a new session preview', () async {
    final gate = Completer<Uint8List>();
    final old = store.acquire();
    final oldOpen = old.open<String>(
      download: () => gate.future,
      openFile: (p) async => p,
      closeResource: (_) async {},
    );
    final expected = expectLater(oldOpen, throwsA(isA<PdfPreviewCancelled>()));
    final clearing = store.clear();
    final fresh = store.acquire();
    final freshFile = await fresh.open<String>(
      download: () async => Uint8List(12),
      openFile: (p) async => p,
      closeResource: (_) async {},
    );
    gate.complete(Uint8List(12));
    await expected;
    await clearing;
    expect(await File(freshFile).exists(), isTrue);
    await fresh.close();
  });
}
