import 'dart:async';
import 'dart:convert';

import 'package:flutter/foundation.dart';
import 'package:http/http.dart' as http;
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';

/// Foreground Server-Sent Events client for `GET /api/updates`.
///
/// Mirrors `web/src/live.ts`: debounces `ready` and `change` events so bursts
/// of server notifications coalesce into a single refresh, refreshes the
/// bearer token on 401, and supports pausing/resuming across app backgrounding.
class LiveUpdatesClient {
  LiveUpdatesClient({
    required this.httpClient,
    required this.oidcClient,
    required this.tokenStore,
    required this.onRefresh,
    this.onSessionRefreshed,
    this.settleDelay = const Duration(milliseconds: 150),
    this.reconnectDelay = const Duration(seconds: 5),
  });

  final http.Client httpClient;
  final OidcClient oidcClient;
  final TokenStore tokenStore;
  final VoidCallback onRefresh;
  final void Function(PairingSession session)? onSessionRefreshed;
  final Duration settleDelay;
  final Duration reconnectDelay;

  StreamSubscription<String>? _lineSub;
  Timer? _settleTimer;
  Timer? _reconnectTimer;
  bool _started = false;
  bool _paused = false;
  bool _disposed = false;
  bool _connecting = false;

  void start() {
    if (_disposed || _started) return;
    _started = true;
    _paused = false;
    unawaited(_connect());
  }

  Future<void> pause() async {
    if (_disposed || !_started || _paused) return;
    _paused = true;
    _settleTimer?.cancel();
    _reconnectTimer?.cancel();
    await _closeStream();
  }

  void resume() {
    if (_disposed || !_started || !_paused) return;
    _paused = false;
    unawaited(_connect());
  }

  Future<void> dispose() async {
    if (_disposed) return;
    _disposed = true;
    _paused = true;
    _settleTimer?.cancel();
    _reconnectTimer?.cancel();
    await _closeStream();
  }

  Future<void> _closeStream() async {
    final sub = _lineSub;
    _lineSub = null;
    await sub?.cancel();
  }

  Future<void> _connect() async {
    if (_disposed || _paused || _connecting || _lineSub != null) return;
    _connecting = true;
    try {
      var session = await tokenStore.read();
      if (session == null || _disposed || _paused) return;

      var response = await _openStream(session);
      if (response.statusCode == 401 && session.refreshToken != null) {
        session = await oidcClient.refresh();
        onSessionRefreshed?.call(session);
        if (_disposed || _paused) return;
        response = await _openStream(session);
      }

      if (response.statusCode != 200) {
        await response.stream.drain<void>();
        _scheduleReconnect();
        return;
      }

      String? currentEvent;
      final dataLines = <String>[];

      void dispatchEvent() {
        if (currentEvent == null && dataLines.isEmpty) return;
        final eventName = currentEvent ?? 'message';
        currentEvent = null;
        dataLines.clear();
        if (eventName == 'ready' || eventName == 'change') {
          _scheduleRefresh();
        }
      }

      _lineSub = response.stream
          .transform(utf8.decoder)
          .transform(const LineSplitter())
          .listen(
            (line) {
              if (line.isEmpty) {
                dispatchEvent();
                return;
              }
              if (line.startsWith(':')) {
                return;
              }
              if (line.startsWith('event:')) {
                currentEvent = line.substring(6).trim();
              } else if (line.startsWith('data:')) {
                dataLines.add(line.substring(5).trimLeft());
              }
            },
            onError: (_) {
              _lineSub = null;
              _scheduleReconnect();
            },
            onDone: () {
              _lineSub = null;
              _scheduleReconnect();
            },
            cancelOnError: true,
          );
    } catch (_) {
      _lineSub = null;
      _scheduleReconnect();
    } finally {
      _connecting = false;
    }
  }

  Future<http.StreamedResponse> _openStream(PairingSession session) {
    final base = Uri.parse(session.appUrl.replaceAll(RegExp(r'/+$'), ''));
    final uri = base.replace(path: '${base.path}/api/updates');
    final request = http.Request('GET', uri)
      ..headers['authorization'] = 'Bearer ${session.accessToken}'
      ..headers['accept'] = 'text/event-stream';
    return httpClient.send(request);
  }

  void _scheduleRefresh() {
    if (_disposed || _paused) return;
    _settleTimer?.cancel();
    _settleTimer = Timer(settleDelay, () {
      if (_disposed || _paused) return;
      onRefresh();
    });
  }

  void _scheduleReconnect() {
    if (_disposed || _paused) return;
    _reconnectTimer?.cancel();
    _reconnectTimer = Timer(reconnectDelay, () {
      if (_disposed || _paused) return;
      unawaited(_connect());
    });
  }
}
