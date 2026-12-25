import 'dart:convert';

import 'package:crypto/crypto.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:ollinone_calendar/pairing/oidc_client.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';

void main() {
  group('OidcClient', () {
    test('discovers OIDC, completes PKCE S256 sign-in, and stores app_url', () async {
      late Uri capturedAuthUrl;
      String? capturedVerifier;

      final mockHttp = MockClient((request) async {
        if (request.url.toString() ==
            'https://hub.example.com/oidc/.well-known/openid-configuration') {
          return http.Response(
            jsonEncode({
              'issuer': 'https://hub.example.com/oidc',
              'authorization_endpoint': 'https://hub.example.com/oidc/auth',
              'token_endpoint': 'https://hub.example.com/oidc/token',
              'revocation_endpoint': 'https://hub.example.com/oidc/revoke',
            }),
            200,
          );
        }
        if (request.url.toString() == 'https://hub.example.com/oidc/token') {
          final body = Uri.splitQueryString(request.body);
          expect(body['grant_type'], 'authorization_code');
          expect(body['code'], 'auth-code-123');
          expect(body['client_id'], 'phone:fyi.ollinone.calendar');
          expect(body['redirect_uri'], 'fyi.ollinone.calendar.mobile:/signed-in');
          capturedVerifier = body['code_verifier'];
          return http.Response(
            jsonEncode({
              'access_token': 'access-1',
              'refresh_token': 'refresh-1',
              'token_type': 'Bearer',
              'expires_in': 900,
              'app_url': 'https://calendar.hub.example.com',
              'user': {'sub': 'user-ana', 'name': 'Ana'},
            }),
            200,
          );
        }
        return http.Response('not found', 404);
      });

      final store = MemoryTokenStore();
      final client = OidcClient(
        httpClient: mockHttp,
        tokenStore: store,
        webAuthLauncher: (authUrl, callbackScheme) async {
          capturedAuthUrl = authUrl;
          expect(callbackScheme, 'fyi.ollinone.calendar.mobile');
          final state = authUrl.queryParameters['state'];
          return Uri.parse(
            'fyi.ollinone.calendar.mobile:/signed-in?code=auth-code-123&state=$state',
          );
        },
      );

      final session = await client.signIn(
        hubUrl: Uri.parse('https://hub.example.com'),
        deviceName: 'Pixel 9',
      );

      expect(capturedAuthUrl.queryParameters['client_id'],
          'phone:fyi.ollinone.calendar');
      expect(capturedAuthUrl.queryParameters['redirect_uri'],
          'fyi.ollinone.calendar.mobile:/signed-in');
      expect(capturedAuthUrl.queryParameters['scope'],
          'openid profile offline_access');
      expect(capturedAuthUrl.queryParameters['code_challenge_method'], 'S256');
      expect(capturedAuthUrl.queryParameters['device_name'], 'Pixel 9');

      // Verify S256 challenge matches verifier.
      final expectedChallenge = base64UrlEncode(
        sha256.convert(utf8.encode(capturedVerifier!)).bytes,
      ).replaceAll('=', '');
      expect(
        capturedAuthUrl.queryParameters['code_challenge'],
        expectedChallenge,
      );

      expect(session.accessToken, 'access-1');
      expect(session.refreshToken, 'refresh-1');
      expect(session.appUrl, 'https://calendar.hub.example.com');
      expect(session.hubUrl, 'https://hub.example.com');
      expect(session.userName, 'Ana');

      final stored = await store.read();
      expect(stored?.accessToken, 'access-1');
      expect(stored?.appUrl, 'https://calendar.hub.example.com');
    });

    test('refresh rotates tokens and updates app_url in storage', () async {
      final store = MemoryTokenStore();
      await store.write(
        PairingSession(
          hubUrl: 'https://hub.example.com',
          appUrl: 'https://old-cal.hub.example.com',
          accessToken: 'access-1',
          refreshToken: 'refresh-1',
          expiresAt: DateTime.utc(2026, 1, 1),
          tokenEndpoint: 'https://hub.example.com/oidc/token',
          revocationEndpoint: 'https://hub.example.com/oidc/revoke',
          userSub: 'user-ana',
          userName: 'Ana',
        ),
      );

      final mockHttp = MockClient((request) async {
        expect(request.url.toString(), 'https://hub.example.com/oidc/token');
        final body = Uri.splitQueryString(request.body);
        expect(body['grant_type'], 'refresh_token');
        expect(body['refresh_token'], 'refresh-1');
        expect(body['client_id'], 'phone:fyi.ollinone.calendar');
        return http.Response(
          jsonEncode({
            'access_token': 'access-2',
            'refresh_token': 'refresh-2',
            'expires_in': 900,
            'app_url': 'https://new-cal.hub.example.com',
          }),
          200,
        );
      });

      final client = OidcClient(
        httpClient: mockHttp,
        tokenStore: store,
        webAuthLauncher: (_, _) async => throw UnimplementedError(),
      );

      final refreshed = await client.refresh();
      expect(refreshed.accessToken, 'access-2');
      expect(refreshed.refreshToken, 'refresh-2');
      expect(refreshed.appUrl, 'https://new-cal.hub.example.com');

      final stored = await store.read();
      expect(stored?.accessToken, 'access-2');
      expect(stored?.refreshToken, 'refresh-2');
      expect(stored?.appUrl, 'https://new-cal.hub.example.com');
    });

    test('disconnect revokes refresh token and clears storage', () async {
      final store = MemoryTokenStore();
      await store.write(
        PairingSession(
          hubUrl: 'https://hub.example.com',
          appUrl: 'https://cal.hub.example.com',
          accessToken: 'access-1',
          refreshToken: 'refresh-1',
          expiresAt: DateTime.utc(2026, 12, 25),
          tokenEndpoint: 'https://hub.example.com/oidc/token',
          revocationEndpoint: 'https://hub.example.com/oidc/revoke',
        ),
      );

      var revoked = false;
      final mockHttp = MockClient((request) async {
        if (request.url.toString() == 'https://hub.example.com/oidc/revoke') {
          final body = Uri.splitQueryString(request.body);
          expect(body['token'], 'refresh-1');
          expect(body['token_type_hint'], 'refresh_token');
          expect(body['client_id'], 'phone:fyi.ollinone.calendar');
          revoked = true;
          return http.Response('', 200);
        }
        return http.Response('not found', 404);
      });

      final client = OidcClient(
        httpClient: mockHttp,
        tokenStore: store,
        webAuthLauncher: (_, _) async => throw UnimplementedError(),
      );

      await client.disconnect();
      expect(revoked, isTrue);
      expect(await store.read(), isNull);
    });
  });
}
