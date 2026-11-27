import 'dart:async';
import 'dart:io';
import 'dart:typed_data';

import 'package:path_provider/path_provider.dart';

class PdfPreviewCancelled implements Exception {
  const PdfPreviewCancelled();
}

/// Only temporary previews live here. User-selected downloads are never touched.
class PdfPreviewStore {
  PdfPreviewStore({Future<Directory> Function()? temporaryDirectory})
    : _temporaryDirectory = temporaryDirectory ?? getTemporaryDirectory;
  static final instance = PdfPreviewStore();
  final Future<Directory> Function() _temporaryDirectory;
  final Set<PdfPreviewLease> _leases = {};
  int _epoch = 0;

  PdfPreviewLease acquire({Future<void> Function()? beforeClose}) {
    final lease = PdfPreviewLease._(this, _epoch, beforeClose);
    _leases.add(lease);
    return lease;
  }

  /// Revocation is synchronous; pending network/native completions cannot reopen.
  Future<void> clear() async {
    _epoch++;
    final pending = _leases.toList();
    await Future.wait(pending.map((lease) => lease.close()));
  }

  /// Run before opening the UI, to clean interrupted previews from older runs.
  Future<void> initialize({bool? cleanLegacyAndroid}) async {
    await _removeStale();
    if (cleanLegacyAndroid ?? Platform.isAndroid) {
      final directory = await _temporaryDirectory();
      // pdfx Android openData used exactly UUID-without-hyphens.pdf in cacheDir.
      // This app has no other producer with that name. Never scan Downloads,
      // recurse into unrelated caches, follow links, or delete arbitrary PDFs.
      final legacy = RegExp(r'^[0-9a-f]{32}\.pdf$');
      await for (final entry in directory.list(followLinks: false)) {
        final name = entry.uri.pathSegments.last;
        if (entry is File && legacy.hasMatch(name)) await entry.delete();
      }
    }
  }

  Future<Directory> _root() async =>
      Directory('${(await _temporaryDirectory()).path}/songs-pdf-preview');

  Future<void> _removeStale() async {
    final root = await _root();
    if (_leases.isEmpty && await root.exists()) {
      await root.delete(recursive: true);
    }
  }
}

class PdfPreviewLease {
  PdfPreviewLease._(this._store, this._epoch, this._beforeClose);
  final Future<void> Function()? _beforeClose;
  final PdfPreviewStore _store;
  final int _epoch;
  bool _closed = false;
  Directory? _directory;
  Future<Object?>? _opening;
  Future<void> Function()? _closeResource;
  Future<void>? _closing;
  bool get _active => !_closed && _epoch == _store._epoch;

  Future<T> open<T>({
    required Future<Uint8List> Function() download,
    required Future<T> Function(String path) openFile,
    required Future<void> Function(T resource) closeResource,
  }) {
    if (_opening != null) throw StateError('Preview already opened');
    final operation = () async {
      if (!_active) throw const PdfPreviewCancelled();
      final bytes = await download();
      if (!_active) throw const PdfPreviewCancelled();
      final root = await _store._root();
      await root.create(recursive: true);
      _directory = await root.createTemp('document-');
      if (!_active) throw const PdfPreviewCancelled();
      final file = File('${_directory!.path}/document.pdf');
      await file.writeAsBytes(bytes, flush: true);
      if (!_active) throw const PdfPreviewCancelled();
      final resource = await openFile(file.path);
      if (!_active) {
        await closeResource(resource);
        throw const PdfPreviewCancelled();
      }
      _closeResource = () => closeResource(resource);
      return resource;
    }();
    _opening = operation;
    return operation;
  }

  Future<void> close() {
    _closed = true;
    return _closing ??= _release();
  }

  Future<void> _release() async {
    try {
      await _beforeClose?.call();
      try {
        await _opening;
      } catch (_) {
        /* Failed/cancelled opens also clean up. */
      }
      await _closeResource?.call();
    } finally {
      if (_directory != null && await _directory!.exists()) {
        await _directory!.delete(recursive: true);
      }
      _store._leases.remove(this);
    }
  }
}
