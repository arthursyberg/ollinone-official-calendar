import 'dart:async';
import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:ollinone_calendar/live/live_updates_client.dart';
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';

class _SseStreamChannel {
  _SseStreamChannel({this.statusCode = 200});

  final int statusCode;
  final StreamController<List<int>> controller = StreamController<List<int>>();
  bool closed = false;

  void sendSse(String event, String data) {
    if (closed) return;
    controller.add(utf8.encode('event: $event\ndata: $data\n\n'));
  }

  Future<void> close() async {
    closed = true;
    await controller.close();
  }
}

class _FakeSseHttpClient extends http.BaseClient {
  final List<http.BaseRequest> requests = [];
  final List<_SseStreamChannel> channels = [];
  final List<int> nextStatusCodes = [];

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    requests.add(request);
    final statusCode = nextStatusCodes.isNotEmpty ? nextStatusCodes.removeAt(0) : 200;
    if (statusCode != 200) {
      return http.StreamedResponse(
        const Stream<List<int>>.empty(),
        statusCode,
      );
    }
    final channel = _SseStreamChannel(statusCode: statusCode);
    channels.add(channel);
    return http.StreamedResponse(
      channel.controller.stream,
      statusCode,
      headers: const {'content-type': 'text/event-stream'},
    );
  }
}

void main() {
  PairingSession makeSession() {
    return PairingSession(
      hubUrl: 'https://hub.example.com',
      appUrl: 'https://calendar.hub.example.com',
      accessToken: 'access-1',
      refreshToken: 'refresh-1',
      expiresAt: DateTime.utc(2026, 12, 25, 12),
      tokenEndpoint: 'https://hub.example.com/oidc/token',
      userSub: 'user-ana',
      userName: 'Ana',
    );
  }

  test('LiveUpdatesClient subscribes with Bearer token, debounces change events, and reconnects on resume', () async {
    final fakeHttp = _FakeSseHttpClient();
    final tokenStore = MemoryTokenStore(makeSession());
    final oidcClient = OidcClient(httpClient: fakeHttp, tokenStore: tokenStore);

    var refreshCount = 0;
    final client = LiveUpdatesClient(
      httpClient: fakeHttp,
      oidcClient: oidcClient,
      tokenStore: tokenStore,
      settleDelay: const Duration(milliseconds: 20),
      reconnectDelay: const Duration(milliseconds: 30),
      onRefresh: () {
        refreshCount++;
      },
    );

    client.start();
    await Future<void>.delayed(const Duration(milliseconds: 10));

    expect(fakeHttp.requests, hasLength(1));
    final req = fakeHttp.requests.first;
    expect(req.url.toString(), 'https://calendar.hub.example.com/api/updates');
    expect(req.headers['authorization'], 'Bearer access-1');
    expect(req.headers['accept'], 'text/event-stream');

    // Ready triggers a refresh after settleDelay
    final ch1 = fakeHttp.channels.first;
    ch1.sendSse('ready', '{}');
    await Future<void>.delayed(const Duration(milliseconds: 40));
    expect(refreshCount, 1);

    // Burst of change events settles into a single refresh
    ch1.sendSse('change', '{"calendarId":"cal-1"}');
    ch1.sendSse('change', '{"calendarId":"cal-2"}');
    await Future<void>.delayed(const Duration(milliseconds: 40));
    expect(refreshCount, 2);

    // Pause closes stream and does not reconnect while paused
    await client.pause();
    await Future<void>.delayed(const Duration(milliseconds: 50));
    expect(fakeHttp.requests, hasLength(1));

    // Resume opens a fresh SSE connection
    client.resume();
    await Future<void>.delayed(const Duration(milliseconds: 10));
    expect(fakeHttp.requests, hasLength(2));
    fakeHttp.channels[1].sendSse('ready', '{}');
    await Future<void>.delayed(const Duration(milliseconds: 40));
    expect(refreshCount, 3);

    await client.dispose();
    await ch1.close();
    await fakeHttp.channels[1].close();
  });
}
