import 'dart:async';

import 'package:flutter/material.dart';
import 'package:pdfx/pdfx.dart';

import 'data.dart';
import 'pdf_cache.dart';

/// Every view owns a revocable native document and its private temporary file.
class SongsPdfReader extends StatefulWidget {
  const SongsPdfReader({
    super.key,
    required this.api,
    required this.session,
    required this.folder,
    required this.file,
  });
  final SongsApi api;
  final Session session;
  final String folder;
  final SongFile file;
  @override
  State<SongsPdfReader> createState() => _SongsPdfReaderState();
}

class _SongsPdfReaderState extends State<SongsPdfReader> {
  late final lease = PdfPreviewStore.instance.acquire(
    beforeClose: _detachViewer,
  );
  late final Future<PdfDocument> document = lease.open<PdfDocument>(
    download: () =>
        widget.api.download(widget.session, widget.folder, widget.file),
    openFile: PdfDocument.openFile,
    closeResource: (document) async {
      if (!document.isClosed) await document.close();
    },
  );
  // Attach the viewer only after its document has opened. If the route closes
  // while downloading, pdfx never receives a late future on a detached viewer.
  PdfControllerPinch? controller;
  int page = 1, count = 0;
  String? error;
  @override
  void initState() {
    super.initState();
    document.then(
      (value) {
        if (!mounted) return;
        setState(
          () => controller = PdfControllerPinch(document: Future.value(value)),
        );
      },
      onError: (Object _) {
        if (mounted) {
          setState(
            () => error =
                'Не удалось открыть PDF. Проверьте доступ и подключение.',
          );
        }
        unawaited(lease.close().catchError((Object _) {}));
      },
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(widget.file.name),
      actions: [
        Center(child: Text('$page / $count')),
        const SizedBox(width: 16),
      ],
    ),
    body: error != null
        ? Center(child: Text(error!))
        : controller == null
        ? const Center(child: CircularProgressIndicator())
        : PdfViewPinch(
            controller: controller!,
            onDocumentLoaded: (d) {
              if (mounted) setState(() => count = d.pagesCount);
            },
            onPageChanged: (p) {
              if (mounted) setState(() => page = p);
            },
            onDocumentError: (_) {
              if (mounted) {
                setState(
                  () => error =
                      'Не удалось открыть PDF. Проверьте доступ и подключение.',
                );
              }
              unawaited(_closePreview().catchError((Object _) {}));
            },
          ),
  );

  Future<void> _detachViewer() async {
    if (mounted && controller != null) {
      final previous = controller;
      setState(() {
        controller = null;
        error ??= 'Предпросмотр закрыт.';
      });
      await WidgetsBinding.instance.endOfFrame;
      previous?.dispose();
    }
    // Page closes enqueue native operations during viewer unmounting.
    await Future<void>.delayed(Duration.zero);
  }

  Future<void> _closePreview() async {
    // Let the viewer release its page textures/descriptors first.
    await Future<void>.delayed(Duration.zero);
    await lease.close();
  }

  @override
  void dispose() {
    controller?.dispose();
    controller = null;
    unawaited(_closePreview().catchError((Object _) {}));
    super.dispose();
  }
}
