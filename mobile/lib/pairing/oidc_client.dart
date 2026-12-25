import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter_web_auth_2/flutter_web_auth_2.dart';
import 'package:http/http.dart' as http;
import 'package:ollinone_calendar/pairing/pairing_uri.dart';
import 'package:ollinone_calendar/pairing/token_store.dart';

typedef WebAuthLauncher = Future<Uri> Function(
  Uri authorizationUrl,
  String callbackUrlScheme,
);

Future<Uri> defaultWebAuthLauncher(
  Uri authorizationUrl,
  String callbackUrlScheme,
) async {
  final result = await FlutterWebAuth2.authenticate(
    url: authorizationUrl.toString(),
    callbackUrlScheme: callbackUrlScheme,
  );
  return Uri.parse(result);
}

class OidcException implements Exception {
  OidcException(this.message);
  final String message;

  @override
  String toString() => message;
}

class OidcDiscovery {
  const OidcDiscovery({
    required this.authorizationEndpoint,
    required this.tokenEndpoint,
    this.revocationEndpoint,
    this.userinfoEndpoint,
  });

  final Uri authorizationEndpoint;
  final Uri tokenEndpoint;
  final Uri? revocationEndpoint;
  final Uri? userinfoEndpoint;
}

class OidcClient {
  OidcClient({
    required this.httpClient,
    required this.tokenStore,
    WebAuthLauncher? webAuthLauncher,
    DateTime Function()? clock,
  })  : _webAuthLauncher = webAuthLauncher ?? defaultWebAuthLauncher,
        _clock = clock ?? DateTime.now;

  final http.Client httpClient;
  final TokenStore tokenStore;
  final WebAuthLauncher _webAuthLauncher;
  final DateTime Function() _clock;

  Future<OidcDiscovery> discover(Uri hubUrl) async {
    final discoveryUri = Uri.parse(
      '${hubUrl.toString()}/oidc/.well-known/openid-configuration',
    );
    final response = await httpClient.get(discoveryUri);
    if (response.statusCode != 200) {
      throw OidcException(
        'Could not reach Hub OIDC discovery (${response.statusCode}).',
      );
    }
    final json = jsonDecode(response.body) as Map<String, dynamic>;
    final authEndpoint = json['authorization_endpoint'] as String?;
    final tokenEndpoint = json['token_endpoint'] as String?;
    if (authEndpoint == null || tokenEndpoint == null) {
      throw OidcException('Hub OIDC discovery is missing required endpoints.');
    }
    final revokeEndpoint = json['revocation_endpoint'] as String?;
    final userinfoEndpoint = json['userinfo_endpoint'] as String?;
    return OidcDiscovery(
      authorizationEndpoint: Uri.parse(authEndpoint),
      tokenEndpoint: Uri.parse(tokenEndpoint),
      revocationEndpoint:
          revokeEndpoint != null ? Uri.parse(revokeEndpoint) : null,
      userinfoEndpoint:
          userinfoEndpoint != null ? Uri.parse(userinfoEndpoint) : null,
    );
  }

  Future<PairingSession> signIn({
    required Uri hubUrl,
    required String deviceName,
  }) async {
    final discovery = await discover(hubUrl);
    final verifier = _randomBase64Url(32);
    final challenge = _s256Challenge(verifier);
    final state = _randomBase64Url(16);

    final authUrl = discovery.authorizationEndpoint.replace(
      queryParameters: {
        ...discovery.authorizationEndpoint.queryParameters,
        'response_type': 'code',
        'client_id': phoneClientId,
        'redirect_uri': phoneRedirectUri,
        'scope': 'openid profile offline_access',
        'code_challenge': challenge,
        'code_challenge_method': 'S256',
        'state': state,
        'device_name': deviceName,
      },
    );

    final callback = await _webAuthLauncher(authUrl, phoneRedirectScheme);
    final error = callback.queryParameters['error'];
    if (error != null) {
      throw OidcException(
        callback.queryParameters['error_description'] ?? 'Sign-in cancelled ($error).',
      );
    }
    if (callback.queryParameters['state'] != state) {
      throw OidcException('Sign-in state mismatch.');
    }
    final code = callback.queryParameters['code'];
    if (code == null || code.isEmpty) {
      throw OidcException('Sign-in did not return an authorization code.');
    }

    final tokenResponse = await httpClient.post(
      discovery.tokenEndpoint,
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: {
        'grant_type': 'authorization_code',
        'code': code,
        'redirect_uri': phoneRedirectUri,
        'client_id': phoneClientId,
        'code_verifier': verifier,
      },
    );

    if (tokenResponse.statusCode != 200) {
      throw OidcException(
        'Token exchange failed (${tokenResponse.statusCode}).',
      );
    }

    final tokenJson = jsonDecode(tokenResponse.body) as Map<String, dynamic>;
    final accessToken = tokenJson['access_token'] as String?;
    if (accessToken == null || accessToken.isEmpty) {
      throw OidcException('Token response missing access_token.');
    }

    final expiresIn = (tokenJson['expires_in'] as num?)?.toInt() ?? 900;
    final userMap = tokenJson['user'] as Map<String, dynamic>?;
    final idClaims = _decodeJwtPayload(tokenJson['id_token'] as String?);
    final appUrl = (idClaims?['app_url'] as String?) ??
        (tokenJson['app_url'] as String?) ??
        hubUrl.toString();

    final session = PairingSession(
      hubUrl: hubUrl.toString(),
      appUrl: appUrl,
      accessToken: accessToken,
      refreshToken: tokenJson['refresh_token'] as String?,
      expiresAt: _clock().toUtc().add(Duration(seconds: expiresIn)),
      tokenEndpoint: discovery.tokenEndpoint.toString(),
      revocationEndpoint: discovery.revocationEndpoint?.toString(),
      userSub: (userMap?['sub'] as String?) ?? (idClaims?['sub'] as String?),
      userName: (userMap?['name'] as String?) ??
          (idClaims?['name'] as String?) ??
          (idClaims?['preferred_username'] as String?),
    );

    await tokenStore.write(session);
    return session;
  }

  Future<PairingSession> refresh() async {
    final current = await tokenStore.read();
    if (current == null || current.refreshToken == null) {
      throw OidcException('No refresh token available.');
    }

    final response = await httpClient.post(
      Uri.parse(current.tokenEndpoint),
      headers: {'Content-Type': 'application/x-www-form-urlencoded'},
      body: {
        'grant_type': 'refresh_token',
        'refresh_token': current.refreshToken!,
        'client_id': phoneClientId,
      },
    );

    if (response.statusCode == 400 || response.statusCode == 401) {
      await tokenStore.clear();
      throw OidcException('Session expired. Please pair again.');
    }
    if (response.statusCode != 200) {
      throw OidcException('Token refresh failed (${response.statusCode}).');
    }

    final json = jsonDecode(response.body) as Map<String, dynamic>;
    final accessToken = json['access_token'] as String?;
    if (accessToken == null || accessToken.isEmpty) {
      throw OidcException('Refresh response missing access_token.');
    }
    final expiresIn = (json['expires_in'] as num?)?.toInt() ?? 900;
    final refreshIdClaims = _decodeJwtPayload(json['id_token'] as String?);
    final updated = current.copyWith(
      accessToken: accessToken,
      refreshToken: (json['refresh_token'] as String?) ?? current.refreshToken,
      appUrl: (refreshIdClaims?['app_url'] as String?) ??
          (json['app_url'] as String?) ??
          current.appUrl,
      expiresAt: _clock().toUtc().add(Duration(seconds: expiresIn)),
    );
    await tokenStore.write(updated);
    return updated;
  }

  Future<void> disconnect() async {
    final current = await tokenStore.read();
    if (current != null &&
        current.refreshToken != null &&
        current.revocationEndpoint != null) {
      try {
        await httpClient.post(
          Uri.parse(current.revocationEndpoint!),
          headers: {'Content-Type': 'application/x-www-form-urlencoded'},
          body: {
            'token': current.refreshToken!,
            'token_type_hint': 'refresh_token',
            'client_id': phoneClientId,
          },
        );
      } catch (_) {
        // Best-effort revocation: always clear local tokens.
      }
    }
    await tokenStore.clear();
  }

  static String _randomBase64Url(int byteLength) {
    final rng = Random.secure();
    final bytes = List<int>.generate(byteLength, (_) => rng.nextInt(256));
    return base64UrlEncode(bytes).replaceAll('=', '');
  }

  static String _s256Challenge(String verifier) {
    final digest = sha256.convert(utf8.encode(verifier));
    return base64UrlEncode(digest.bytes).replaceAll('=', '');
  }

  static Map<String, dynamic>? _decodeJwtPayload(String? jwt) {
    if (jwt == null) return null;
    final parts = jwt.split('.');
    if (parts.length != 3) return null;
    try {
      final normalized = base64Url.normalize(parts[1]);
      final decoded = utf8.decode(base64Url.decode(normalized));
      return jsonDecode(decoded) as Map<String, dynamic>;
    } catch (_) {
      return null;
    }
  }
}
