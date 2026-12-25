import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class PairingSession {
  const PairingSession({
    required this.hubUrl,
    required this.appUrl,
    required this.accessToken,
    required this.expiresAt,
    required this.tokenEndpoint,
    this.refreshToken,
    this.revocationEndpoint,
    this.userSub,
    this.userName,
  });

  final String hubUrl;
  final String appUrl;
  final String accessToken;
  final String? refreshToken;
  final DateTime expiresAt;
  final String tokenEndpoint;
  final String? revocationEndpoint;
  final String? userSub;
  final String? userName;

  PairingSession copyWith({
    String? hubUrl,
    String? appUrl,
    String? accessToken,
    String? refreshToken,
    DateTime? expiresAt,
    String? tokenEndpoint,
    String? revocationEndpoint,
    String? userSub,
    String? userName,
  }) {
    return PairingSession(
      hubUrl: hubUrl ?? this.hubUrl,
      appUrl: appUrl ?? this.appUrl,
      accessToken: accessToken ?? this.accessToken,
      refreshToken: refreshToken ?? this.refreshToken,
      expiresAt: expiresAt ?? this.expiresAt,
      tokenEndpoint: tokenEndpoint ?? this.tokenEndpoint,
      revocationEndpoint: revocationEndpoint ?? this.revocationEndpoint,
      userSub: userSub ?? this.userSub,
      userName: userName ?? this.userName,
    );
  }

  Map<String, dynamic> toJson() => {
        'hubUrl': hubUrl,
        'appUrl': appUrl,
        'accessToken': accessToken,
        'refreshToken': refreshToken,
        'expiresAt': expiresAt.toUtc().toIso8601String(),
        'tokenEndpoint': tokenEndpoint,
        'revocationEndpoint': revocationEndpoint,
        'userSub': userSub,
        'userName': userName,
      };

  static PairingSession? fromJson(Map<String, dynamic>? json) {
    if (json == null) return null;
    final hubUrl = json['hubUrl'] as String?;
    final appUrl = json['appUrl'] as String?;
    final accessToken = json['accessToken'] as String?;
    final expiresAtRaw = json['expiresAt'] as String?;
    final tokenEndpoint = json['tokenEndpoint'] as String?;
    if (hubUrl == null ||
        appUrl == null ||
        accessToken == null ||
        expiresAtRaw == null ||
        tokenEndpoint == null) {
      return null;
    }
    final expiresAt = DateTime.tryParse(expiresAtRaw);
    if (expiresAt == null) return null;
    return PairingSession(
      hubUrl: hubUrl,
      appUrl: appUrl,
      accessToken: accessToken,
      refreshToken: json['refreshToken'] as String?,
      expiresAt: expiresAt,
      tokenEndpoint: tokenEndpoint,
      revocationEndpoint: json['revocationEndpoint'] as String?,
      userSub: json['userSub'] as String?,
      userName: json['userName'] as String?,
    );
  }
}

abstract interface class TokenStore {
  Future<PairingSession?> read();
  Future<void> write(PairingSession session);
  Future<void> clear();
}

class SecureTokenStore implements TokenStore {
  SecureTokenStore([FlutterSecureStorage? storage])
      : _storage = storage ?? const FlutterSecureStorage();

  static const String _key = 'ollinone.calendar.pairing_session';
  final FlutterSecureStorage _storage;

  @override
  Future<PairingSession?> read() async {
    final raw = await _storage.read(key: _key);
    if (raw == null || raw.isEmpty) return null;
    try {
      final decoded = jsonDecode(raw) as Map<String, dynamic>;
      return PairingSession.fromJson(decoded);
    } catch (_) {
      return null;
    }
  }

  @override
  Future<void> write(PairingSession session) {
    return _storage.write(key: _key, value: jsonEncode(session.toJson()));
  }

  @override
  Future<void> clear() {
    return _storage.delete(key: _key);
  }
}

class MemoryTokenStore implements TokenStore {
  MemoryTokenStore([this._session]);

  PairingSession? _session;

  @override
  Future<PairingSession?> read() async => _session;

  @override
  Future<void> write(PairingSession session) async {
    _session = session;
  }

  @override
  Future<void> clear() async {
    _session = null;
  }
}
