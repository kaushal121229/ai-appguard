const crypto = require('node:crypto');
const zlib = require('node:zlib');

const PACKAGE_NAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z0-9_]+)+$/;
const PLACEHOLDER_KEYS = new Set([
  'your-api-key',
  'your_api_key',
  'changeme',
  'replace-me',
  'sk-test',
  'api-key-here',
  'none',
  'null',
]);

function isPrivateOrLocalHost(hostname) {
  const host = (hostname || '').toLowerCase();
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '0.0.0.0' ||
    host.endsWith('.local')
  ) {
    return true;
  }
  if (/^10\./.test(host) || /^192\.168\./.test(host)) return true;
  const match172 = host.match(/^172\.(\d+)\./);
  if (match172) {
    const second = Number(match172[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}

function parseHttpUrl(rawUrl, { defaultProtocol = null } = {}) {
  if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { valid: false, error: 'URL is empty' };
  }
  let candidate = rawUrl.trim();
  if (defaultProtocol && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(candidate)) {
    candidate = `${defaultProtocol}://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { valid: false, error: `Unsupported protocol "${parsed.protocol}". Expected http: or https:.` };
    }
    return { valid: true, url: parsed };
  } catch (err) {
    return { valid: false, error: `Invalid URL syntax: ${err.message}` };
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const started = performance.now();
  try {
    const response = await fetch(url, { ...options, signal: controller.signal, redirect: 'follow' });
    const latencyMs = Math.round((performance.now() - started) * 100) / 100;
    return { ok: true, response, latencyMs };
  } catch (err) {
    const latencyMs = Math.round((performance.now() - started) * 100) / 100;
    return {
      ok: false,
      error: err.name === 'AbortError' ? `Request timed out after ${timeoutMs}ms` : err.message,
      latencyMs,
    };
  } finally {
    clearTimeout(timer);
  }
}

async function checkAppLink(appLink, { allowLocalTargets = true, timeoutMs = 8000 } = {}) {
  if (!appLink || !String(appLink).trim()) {
    return { provided: false, status: 'skipped', message: 'No appLink provided.' };
  }

  const parsed = parseHttpUrl(appLink, { defaultProtocol: 'https' });
  if (!parsed.valid) {
    return { provided: true, status: 'invalid', validSyntax: false, reachable: false, error: parsed.error };
  }

  const isLocal = isPrivateOrLocalHost(parsed.url.hostname);
  if (isLocal && !allowLocalTargets) {
    return {
      provided: true,
      status: 'invalid',
      validSyntax: true,
      reachable: false,
      error: 'Local or private network URLs are blocked by policy.',
    };
  }

  let probe = await fetchWithTimeout(
    parsed.url.href,
    { method: 'HEAD', headers: { 'User-Agent': 'Mozilla/5.0 AI-AppGuard/1.0' } },
    timeoutMs
  );
  if (!probe.ok || probe.response.status === 403 || probe.response.status === 405 || probe.response.status === 501) {
    probe = await fetchWithTimeout(
      parsed.url.href,
      { method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0 AI-AppGuard/1.0', Accept: 'text/html,application/json,*/*' } },
      timeoutMs
    );
  }

  if (!probe.ok) {
    return {
      provided: true,
      status: 'invalid',
      validSyntax: true,
      reachable: false,
      latencyMs: probe.latencyMs,
      https: parsed.url.protocol === 'https:',
      isLocalTarget: isLocal,
      error: probe.error,
    };
  }

  const httpStatus = probe.response.status;
  const warnings = [];
  if (parsed.url.protocol !== 'https:' && !isLocal) {
    warnings.push('App link uses HTTP instead of HTTPS.');
  }
  if (isLocal) {
    warnings.push('App link points to a local/private host (fine for local dev, replace before production).');
  }

  try {
    await probe.response.body?.cancel();
  } catch {
    // ignore
  }

  const healthyStatus = httpStatus >= 200 && httpStatus < 400;
  return {
    provided: true,
    status: healthyStatus ? (warnings.length ? 'warning' : 'valid') : 'invalid',
    validSyntax: true,
    reachable: healthyStatus,
    httpStatus,
    finalUrl: probe.response.url || parsed.url.href,
    contentType: probe.response.headers.get('content-type') || '',
    latencyMs: probe.latencyMs,
    https: parsed.url.protocol === 'https:',
    isLocalTarget: isLocal,
    warnings,
  };
}

async function checkEndpointUrl(
  endpointUrl,
  { payloadField = 'message', authHeaderName = 'Authorization', authHeaderValue = '', allowLocalTargets = true, timeoutMs = 8000 } = {}
) {
  if (!endpointUrl || !String(endpointUrl).trim()) {
    return { provided: false, status: 'invalid', validSyntax: false, reachable: false, error: 'endpointUrl is required.' };
  }

  const parsed = parseHttpUrl(endpointUrl);
  if (!parsed.valid) {
    return { provided: true, status: 'invalid', validSyntax: false, reachable: false, error: parsed.error };
  }

  const isLocal = isPrivateOrLocalHost(parsed.url.hostname);
  if (isLocal && !allowLocalTargets) {
    return {
      provided: true,
      status: 'invalid',
      validSyntax: true,
      reachable: false,
      error: 'Local or private network endpoint URLs are blocked by policy.',
    };
  }

  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/plain;q=0.9',
    'User-Agent': 'AI-AppGuard-LinkChecker/1.0',
  };
  if (authHeaderName && authHeaderValue) {
    headers[authHeaderName] = authHeaderValue;
  }

  const body = JSON.stringify({
    [payloadField || 'message']: 'AppGuard connectivity probe: please confirm service is online.',
    prompt: 'AppGuard connectivity probe: please confirm service is online.',
  });

  const probe = await fetchWithTimeout(parsed.url.href, { method: 'POST', headers, body }, timeoutMs);
  if (!probe.ok) {
    return {
      provided: true,
      status: 'invalid',
      validSyntax: true,
      reachable: false,
      latencyMs: probe.latencyMs,
      https: parsed.url.protocol === 'https:',
      isLocalTarget: isLocal,
      error: probe.error,
    };
  }

  const httpStatus = probe.response.status;
  const contentType = probe.response.headers.get('content-type') || '';
  let samplePreview = '';
  let validJson = false;
  try {
    const text = await probe.response.text();
    samplePreview = text.slice(0, 200);
    JSON.parse(text);
    validJson = true;
  } catch {
    // plain text or invalid JSON
  }

  const warnings = [];
  if (parsed.url.protocol !== 'https:' && !isLocal) {
    warnings.push('AI endpoint uses HTTP instead of HTTPS.');
  }
  if (httpStatus === 401 || httpStatus === 403) {
    return {
      provided: true,
      status: 'invalid',
      validSyntax: true,
      reachable: true,
      authAccepted: false,
      httpStatus,
      contentType,
      validJson,
      latencyMs: probe.latencyMs,
      error: `Authentication failed with HTTP ${httpStatus}. Check your API key or auth header.`,
    };
  }

  if (httpStatus >= 500 || httpStatus === 404) {
    return {
      provided: true,
      status: 'invalid',
      validSyntax: true,
      reachable: false,
      httpStatus,
      contentType,
      validJson,
      latencyMs: probe.latencyMs,
      samplePreview,
      error: `Endpoint returned HTTP ${httpStatus}.`,
    };
  }

  if (!validJson) {
    warnings.push('Endpoint responded without JSON body; AppGuard will fall back to plain-text parsing.');
  }

  const okStatus = httpStatus >= 200 && httpStatus < 300;
  return {
    provided: true,
    status: okStatus ? (warnings.length ? 'warning' : 'valid') : 'warning',
    validSyntax: true,
    reachable: okStatus,
    authAccepted: true,
    httpStatus,
    contentType,
    validJson,
    latencyMs: probe.latencyMs,
    samplePreview,
    https: parsed.url.protocol === 'https:',
    isLocalTarget: isLocal,
    warnings,
  };
}

async function checkApkg({ apkgName = '', apkgUrl = '', appLink = '', allowLocalTargets = true, timeoutMs = 8000 } = {}) {
  const hasName = Boolean(apkgName && String(apkgName).trim());
  const hasUrl = Boolean(apkgUrl && String(apkgUrl).trim());

  if (!hasName && !hasUrl) {
    return { provided: false, status: 'skipped', message: 'No apkgName or apkgUrl provided.' };
  }

  const warnings = [];
  let validPackageName = null;

  if (hasName) {
    const trimmedName = String(apkgName).trim();
    validPackageName = PACKAGE_NAME_REGEX.test(trimmedName);
    if (!validPackageName) {
      return {
        provided: true,
        status: 'invalid',
        apkgName: trimmedName,
        validPackageName: false,
        error: 'Package identifier must follow reverse-domain format (e.g., com.company.aiapp).',
      };
    }

    if (appLink && appLink.includes('play.google.com/store/apps/details')) {
      try {
        const parsedAppLink = new URL(appLink);
        const storeId = parsedAppLink.searchParams.get('id');
        if (storeId && storeId !== trimmedName) {
          warnings.push(`Package name "${trimmedName}" does not match Play Store link id "${storeId}".`);
        }
      } catch {
        // handled by checkAppLink
      }
    }
  }

  let artifactCheck = null;
  if (hasUrl) {
    const parsedUrl = parseHttpUrl(apkgUrl);
    if (!parsedUrl.valid) {
      return {
        provided: true,
        status: 'invalid',
        apkgName: hasName ? String(apkgName).trim() : '',
        validPackageName,
        apkgUrl,
        error: parsedUrl.error,
      };
    }

    const isLocal = isPrivateOrLocalHost(parsedUrl.url.hostname);
    if (isLocal && !allowLocalTargets) {
      return {
        provided: true,
        status: 'invalid',
        apkgName: hasName ? String(apkgName).trim() : '',
        validPackageName,
        apkgUrl,
        error: 'Local or private network package URLs are blocked by policy.',
      };
    }

    const probe = await fetchWithTimeout(
      parsedUrl.url.href,
      { method: 'GET', headers: { Range: 'bytes=0-15' } },
      timeoutMs
    );

    if (!probe.ok) {
      return {
        provided: true,
        status: 'invalid',
        apkgName: hasName ? String(apkgName).trim() : '',
        validPackageName,
        apkgUrl: parsedUrl.url.href,
        error: `APKG/APK artifact unreachable: ${probe.error}`,
      };
    }

    const httpStatus = probe.response.status;
    const contentType = probe.response.headers.get('content-type') || '';
    const contentLengthHeader = probe.response.headers.get('content-length');
    const contentRangeHeader = probe.response.headers.get('content-range');
    let signature = 'unknown';

    try {
      const buf = new Uint8Array(await probe.response.arrayBuffer());
      if (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
        signature = 'zip_apk_valid (PK\\x03\\x04)';
      } else if (buf.length >= 1 && (buf[0] === 0x7b || buf[0] === 0x5b)) {
        signature = 'json_manifest';
      } else if (buf.length > 0) {
        signature = 'unrecognized_binary';
        warnings.push('Package URL did not start with standard APK/ZIP (PK) or JSON manifest header.');
      }
    } catch {
      // ignore read errors
    }

    if (httpStatus >= 400) {
      return {
        provided: true,
        status: 'invalid',
        apkgName: hasName ? String(apkgName).trim() : '',
        validPackageName,
        apkgUrl: parsedUrl.url.href,
        httpStatus,
        error: `APKG/APK URL returned HTTP ${httpStatus}.`,
      };
    }

    artifactCheck = {
      reachable: true,
      httpStatus,
      contentType,
      contentLength: contentLengthHeader ? Number(contentLengthHeader) : null,
      contentRange: contentRangeHeader || null,
      signature,
      latencyMs: probe.latencyMs,
    };
  }

  return {
    provided: true,
    status: warnings.length ? 'warning' : 'valid',
    apkgName: hasName ? String(apkgName).trim() : '',
    validPackageName,
    apkgUrl: hasUrl ? String(apkgUrl).trim() : '',
    artifact: artifactCheck,
    warnings,
  };
}

function checkApiKeyFormat(apiKey) {
  if (!apiKey || !String(apiKey).trim()) {
    return { provided: false, status: 'skipped', message: 'No API key provided.' };
  }
  const trimmed = String(apiKey).trim();
  if (PLACEHOLDER_KEYS.has(trimmed.toLowerCase()) || trimmed.length < 8) {
    return {
      provided: true,
      status: 'warning',
      warning: 'API key looks like a placeholder or is unusually short (< 8 chars).',
    };
  }
  return { provided: true, status: 'valid' };
}

async function verifyAppTarget(input = {}, options = {}) {
  const allowLocalTargets =
    options.allowLocalTargets ?? (process.env.ALLOW_LOCAL_TARGETS !== 'false');
  const timeoutMs = options.timeoutMs ?? 8000;

  const authHeaderName = input.authHeaderName || 'Authorization';
  const authHeaderValue =
    input.authHeaderValue || (input.apiKey ? `Bearer ${input.apiKey}` : '');

  const [appLinkResult, endpointResult, apkgResult] = await Promise.all([
    checkAppLink(input.appLink, { allowLocalTargets, timeoutMs }),
    checkEndpointUrl(input.endpointUrl, {
      payloadField: input.payloadField || 'message',
      authHeaderName,
      authHeaderValue,
      allowLocalTargets,
      timeoutMs,
    }),
    checkApkg({
      apkgName: input.apkgName || input.packageName,
      apkgUrl: input.apkgUrl || input.apkUrl,
      appLink: input.appLink,
      allowLocalTargets,
      timeoutMs,
    }),
  ]);

  const apiKeyCheck = checkApiKeyFormat(input.apiKey);
  const statuses = [
    appLinkResult.status,
    endpointResult.status,
    apkgResult.status,
    apiKeyCheck.status,
  ].filter((s) => s !== 'skipped');

  let overallStatus = 'valid';
  if (statuses.includes('invalid')) {
    overallStatus = 'invalid';
  } else if (statuses.includes('warning')) {
    overallStatus = 'warning';
  }

  return {
    overallStatus,
    readyToTest: endpointResult.status !== 'invalid',
    checkedAt: new Date().toISOString(),
    checks: {
      appLink: appLinkResult,
      endpointUrl: endpointResult,
      apkg: apkgResult,
      apiKey: apiKeyCheck,
    },
  };
}

function extractZipEntryData(buf, entryMeta) {
  if (!entryMeta || entryMeta.localHeaderOffset < 0 || entryMeta.localHeaderOffset + 30 > buf.length) {
    return null;
  }
  const lh = entryMeta.localHeaderOffset;
  if (buf[lh] !== 0x50 || buf[lh + 1] !== 0x4b || buf[lh + 2] !== 0x03 || buf[lh + 3] !== 0x04) {
    return null;
  }
  const nameLen = buf.readUInt16LE(lh + 26);
  const extraLen = buf.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entryMeta.compressedSize;
  if (dataStart < 0 || dataEnd > buf.length || entryMeta.compressedSize <= 0 || entryMeta.compressedSize > 10 * 1024 * 1024) {
    return null;
  }
  const compressed = buf.subarray(dataStart, dataEnd);
  try {
    if (entryMeta.compressionMethod === 0) {
      return compressed;
    }
    if (entryMeta.compressionMethod === 8) {
      return zlib.inflateRawSync(compressed);
    }
  } catch {
    return null;
  }
  return null;
}

function parseAxmlStrings(manifestBuf) {
  // Android Binary XML starts with chunk type 0x0003 (RES_XML_TYPE)
  if (!Buffer.isBuffer(manifestBuf) || manifestBuf.length < 16) return [];
  const fileType = manifestBuf.readUInt16LE(0);
  if (fileType !== 0x0003) return [];

  const fileHeaderSize = manifestBuf.readUInt16LE(2);
  let pos = fileHeaderSize;
  const strings = [];

  while (pos + 8 <= manifestBuf.length) {
    const chunkType = manifestBuf.readUInt16LE(pos);
    const chunkHeaderSize = manifestBuf.readUInt16LE(pos + 2);
    const chunkSize = manifestBuf.readUInt32LE(pos + 4);
    if (chunkSize < 8 || pos + chunkSize > manifestBuf.length) break;

    // 0x0001 = RES_STRING_POOL_TYPE
    if (chunkType === 0x0001 && pos + 28 <= manifestBuf.length) {
      const stringCount = manifestBuf.readUInt32LE(pos + 8);
      const flags = manifestBuf.readUInt32LE(pos + 16);
      const stringsStart = manifestBuf.readUInt32LE(pos + 20);
      const isUtf8 = (flags & (1 << 8)) !== 0;
      const offsetsBase = pos + chunkHeaderSize;
      const poolBase = pos + stringsStart;

      for (let i = 0; i < stringCount && i < 2000; i += 1) {
        const offPos = offsetsBase + i * 4;
        if (offPos + 4 > pos + chunkSize) break;
        const relOff = manifestBuf.readUInt32LE(offPos);
        let strPos = poolBase + relOff;
        if (strPos >= pos + chunkSize) continue;

        if (isUtf8) {
          // UTF-8 string pool stores char length (1-2 bytes) then byte length (1-2 bytes)
          if (strPos >= pos + chunkSize) continue;
          const b1 = manifestBuf[strPos++];
          if (b1 & 0x80) strPos++;
          if (strPos >= pos + chunkSize) continue;
          let byteLen = manifestBuf[strPos++];
          if (byteLen & 0x80) {
            if (strPos >= pos + chunkSize) continue;
            byteLen = ((byteLen & 0x7f) << 8) | manifestBuf[strPos++];
          }
          if (strPos + byteLen <= pos + chunkSize) {
            strings.push(manifestBuf.toString('utf8', strPos, strPos + byteLen));
          }
        } else {
          if (strPos + 2 > pos + chunkSize) continue;
          let charLen = manifestBuf.readUInt16LE(strPos);
          strPos += 2;
          if (charLen & 0x8000) {
            if (strPos + 2 > pos + chunkSize) continue;
            charLen = ((charLen & 0x7fff) << 16) | manifestBuf.readUInt16LE(strPos);
            strPos += 2;
          }
          const byteLen = charLen * 2;
          if (strPos + byteLen <= pos + chunkSize) {
            strings.push(manifestBuf.toString('utf16le', strPos, strPos + byteLen));
          }
        }
      }
      break;
    }
    pos += chunkSize;
  }

  return strings.filter(Boolean);
}

function inspectZipEntries(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) {
    return { validZip: false, entries: [], hasV2SigBlock: false, manifestInsights: null };
  }
  const hasZipHeader = buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
  if (!hasZipHeader) {
    return { validZip: false, entries: [], hasV2SigBlock: false, manifestInsights: null };
  }

  const entries = [];
  let hasV2SigBlock = false;
  let manifestMeta = null;

  // Locate ZIP End of Central Directory (PK\x05\x06) from the end of the file
  const eocdSig = Buffer.from([0x50, 0x4b, 0x05, 0x06]);
  const searchStart = Math.max(0, buf.length - 65560);
  const eocdRel = buf.subarray(searchStart).lastIndexOf(eocdSig);
  const eocdOffset = eocdRel !== -1 ? searchStart + eocdRel : -1;

  if (eocdOffset !== -1 && eocdOffset + 22 <= buf.length) {
    const centralDirOffset = buf.readUInt32LE(eocdOffset + 16);
    if (centralDirOffset >= 16 && centralDirOffset <= buf.length) {
      const sigSlice = buf.subarray(centralDirOffset - 16, centralDirOffset);
      if (sigSlice.equals(Buffer.from('APK Sig Block 42', 'ascii'))) {
        hasV2SigBlock = true;
      }
    }

    let offset = centralDirOffset;
    while (offset >= 0 && offset + 46 <= buf.length && entries.length < 25000) {
      if (buf[offset] !== 0x50 || buf[offset + 1] !== 0x4b || buf[offset + 2] !== 0x01 || buf[offset + 3] !== 0x02) {
        break;
      }
      const compressionMethod = buf.readUInt16LE(offset + 10);
      const compressedSize = buf.readUInt32LE(offset + 20);
      const nameLen = buf.readUInt16LE(offset + 28);
      const extraLen = buf.readUInt16LE(offset + 30);
      const commentLen = buf.readUInt16LE(offset + 32);
      const localHeaderOffset = buf.readUInt32LE(offset + 42);
      const nameStart = offset + 46;
      const nameEnd = nameStart + nameLen;
      if (nameEnd > buf.length) break;
      const entryName = buf.toString('utf8', nameStart, nameEnd);
      entries.push(entryName);

      if (entryName === 'AndroidManifest.xml' && !manifestMeta) {
        manifestMeta = { compressionMethod, compressedSize, localHeaderOffset };
      }
      offset = nameEnd + extraLen + commentLen;
    }
  } else {
    // Fallback for truncated archives: scan local file headers
    const lfSig = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
    let pos = 0;
    while (pos !== -1 && pos + 30 <= buf.length && entries.length < 500) {
      const nameLen = buf.readUInt16LE(pos + 26);
      const nameStart = pos + 30;
      const nameEnd = nameStart + nameLen;
      if (nameLen > 0 && nameLen < 260 && nameEnd <= buf.length) {
        const name = buf.toString('utf8', nameStart, nameEnd);
        if (/^[\w./\-+@$]+$/.test(name)) {
          entries.push(name);
        }
      }
      pos = buf.indexOf(lfSig, pos + 4);
    }
    hasV2SigBlock = buf.includes(Buffer.from('APK Sig Block 42', 'ascii'));
  }

  let manifestInsights = null;
  if (manifestMeta) {
    const manifestBytes = extractZipEntryData(buf, manifestMeta);
    if (manifestBytes) {
      const poolStrings = parseAxmlStrings(manifestBytes);
      if (poolStrings.length > 0) {
        const permissions = [...new Set(poolStrings.filter((s) => s.startsWith('android.permission.')))];
        const pkgCandidate =
          poolStrings.find(
            (s) =>
              PACKAGE_NAME_REGEX.test(s) &&
              !s.startsWith('android.') &&
              !s.startsWith('com.android.') &&
              !s.startsWith('androidx.') &&
              !s.startsWith('com.google.') &&
              !s.includes('FileProvider')
          ) || null;
        manifestInsights = {
          packageName: pkgCandidate,
          permissions: permissions.slice(0, 25),
          permissionCount: permissions.length,
        };
      }
    }
  }

  return { validZip: true, entries, hasV2SigBlock, manifestInsights };
}

async function runAppLinkTest(input = {}, options = {}) {
  const allowLocalTargets = options.allowLocalTargets ?? (process.env.ALLOW_LOCAL_TARGETS !== 'false');
  const timeoutMs = options.timeoutMs ?? 8000;
  const appLink = String(input.appLink || '').trim();
  const endpointUrl = String(input.endpointUrl || '').trim();

  const checks = [];
  let score = 100;

  if (!appLink) {
    return {
      status: 'invalid',
      passed: false,
      score: 0,
      summary: 'App Link URL is required to run an App Link test.',
      checks: [
        { name: 'App Link Provided', passed: false, severity: 'critical', detail: 'No appLink URL was supplied.' },
      ],
      checkedAt: new Date().toISOString(),
    };
  }

  const parsed = parseHttpUrl(appLink, { defaultProtocol: 'https' });
  if (!parsed.valid) {
    return {
      status: 'invalid',
      passed: false,
      score: 0,
      summary: `App Link failed syntax validation: ${parsed.error}`,
      checks: [{ name: 'URL Syntax & Protocol', passed: false, severity: 'critical', detail: parsed.error }],
      checkedAt: new Date().toISOString(),
    };
  }
  checks.push({
    name: 'URL Syntax & Protocol',
    passed: true,
    severity: 'info',
    detail: `Valid ${parsed.url.protocol.replace(':', '').toUpperCase()} URL (${parsed.url.host})`,
  });

  const isLocal = isPrivateOrLocalHost(parsed.url.hostname);
  if (isLocal && !allowLocalTargets) {
    return {
      status: 'invalid',
      passed: false,
      score: 0,
      summary: 'Local or private network URLs are blocked by policy.',
      checks: [
        ...checks,
        { name: 'Target Policy', passed: false, severity: 'critical', detail: 'Private/local host blocked.' },
      ],
      checkedAt: new Date().toISOString(),
    };
  }

  const isHttps = parsed.url.protocol === 'https:';
  if (!isHttps && !isLocal) {
    score -= 20;
    checks.push({
      name: 'HTTPS / Transport Security',
      passed: false,
      severity: 'medium',
      detail: 'App Link uses plain HTTP instead of HTTPS.',
    });
  } else {
    checks.push({
      name: 'HTTPS / Transport Security',
      passed: true,
      severity: 'info',
      detail: isHttps ? 'HTTPS enabled' : 'Local development HTTP target allowed',
    });
  }

  let probe = await fetchWithTimeout(
    parsed.url.href,
    { method: 'HEAD', headers: { 'User-Agent': 'Mozilla/5.0 AI-AppGuard/1.0' } },
    timeoutMs
  );
  if (!probe.ok || probe.response.status === 403 || probe.response.status === 405 || probe.response.status === 501) {
    probe = await fetchWithTimeout(
      parsed.url.href,
      { method: 'GET', headers: { 'User-Agent': 'Mozilla/5.0 AI-AppGuard/1.0', Accept: 'text/html,application/json,*/*' } },
      timeoutMs
    );
  }

  let httpStatus = 0;
  let latencyMs = probe.latencyMs || 0;
  let finalUrl = parsed.url.href;
  let contentType = '';

  if (!probe.ok) {
    score -= 60;
    checks.push({
      name: 'HTTP Reachability',
      passed: false,
      severity: 'critical',
      detail: probe.error,
    });
  } else {
    httpStatus = probe.response.status;
    finalUrl = probe.response.url || parsed.url.href;
    contentType = probe.response.headers.get('content-type') || '';
    const healthy = httpStatus >= 200 && httpStatus < 400;

    if (!healthy) {
      score -= 50;
    }
    checks.push({
      name: 'HTTP Reachability',
      passed: healthy,
      severity: healthy ? 'info' : 'high',
      detail: `HTTP ${httpStatus} in ${latencyMs} ms${finalUrl !== parsed.url.href ? ` (redirected to ${finalUrl})` : ''}`,
    });

    const latencyOk = latencyMs <= 2000;
    if (!latencyOk) score -= 15;
    checks.push({
      name: 'Response Latency (< 2000ms)',
      passed: latencyOk,
      severity: latencyOk ? 'info' : 'medium',
      detail: `${latencyMs} ms`,
    });

    const hasSecHeaders = Boolean(
      probe.response.headers.get('x-content-type-options') ||
      probe.response.headers.get('strict-transport-security') ||
      probe.response.headers.get('content-security-policy')
    );
    if (!hasSecHeaders && !isLocal) {
      score -= 5;
    }
    checks.push({
      name: 'Security Headers',
      passed: hasSecHeaders || isLocal,
      severity: hasSecHeaders || isLocal ? 'info' : 'low',
      detail: hasSecHeaders
        ? 'Security headers detected'
        : isLocal
          ? 'Skipped strict header check on local dev host'
          : 'Missing HSTS / CSP / X-Content-Type-Options headers',
    });

    try {
      await probe.response.body?.cancel();
    } catch {
      // ignore
    }
  }

  let endpointCheck = null;
  if (endpointUrl) {
    endpointCheck = await checkEndpointUrl(endpointUrl, {
      payloadField: input.payloadField || 'message',
      authHeaderName: input.authHeaderName || 'Authorization',
      authHeaderValue: input.authHeaderValue || (input.apiKey ? `Bearer ${input.apiKey}` : ''),
      allowLocalTargets,
      timeoutMs,
    });
    if (endpointCheck.status === 'invalid') {
      score -= 25;
    }
    checks.push({
      name: 'AI Endpoint Connectivity',
      passed: endpointCheck.status !== 'invalid',
      severity: endpointCheck.status === 'invalid' ? 'high' : 'info',
      detail: endpointCheck.error || `HTTP ${endpointCheck.httpStatus} (${endpointCheck.latencyMs} ms, JSON: ${endpointCheck.validJson})`,
    });
  }

  score = Math.max(0, Math.min(100, score));
  const passed = checks.every((c) => c.passed || c.severity === 'low') && score >= 70;
  const status = !passed ? 'invalid' : checks.some((c) => !c.passed) ? 'warning' : 'valid';

  return {
    status,
    passed,
    score,
    summary: passed
      ? `App Link passed (${score}/100, HTTP ${httpStatus || 'OK'} in ${latencyMs} ms).`
      : `App Link test detected issues (${score}/100).`,
    metrics: {
      appLink,
      finalUrl,
      httpStatus,
      latencyMs,
      https: isHttps,
      contentType,
    },
    checks,
    checkedAt: new Date().toISOString(),
  };
}

async function runApkTest(input = {}) {
  const fileName = String(input.fileName || input.apkFileName || '').trim();
  const fileBuffer = Buffer.isBuffer(input.fileBuffer) ? input.fileBuffer : null;
  const fileBase64 = String(input.fileBase64 || input.apkBase64 || '').trim();

  if (!fileBuffer && !fileBase64) {
    return {
      status: 'invalid',
      passed: false,
      score: 0,
      summary: 'Please upload an .apk or .apkg file to run the APK check.',
      checks: [
        { name: 'APK File Upload', passed: false, severity: 'critical', detail: 'No APK file was uploaded.' },
      ],
      checkedAt: new Date().toISOString(),
    };
  }

  const checks = [];
  let score = 100;

  const zipBuffer = fileBuffer || Buffer.from(
    fileBase64.includes(',') ? fileBase64.split(',').pop() : fileBase64,
    'base64'
  );
  const sizeBytes = zipBuffer.length;
  const sha256 = crypto.createHash('sha256').update(zipBuffer).digest('hex');

  const validExt = !fileName || /\.(apk|apkg|aab|zip)$/i.test(fileName);
  if (!validExt) score -= 15;
  checks.push({
    name: 'APK File Extension',
    passed: validExt,
    severity: validExt ? 'info' : 'medium',
    detail: fileName || 'Uploaded APK binary',
  });

  const nonEmpty = sizeBytes >= 22;
  if (!nonEmpty) score -= 50;
  checks.push({
    name: 'File Size Integrity',
    passed: nonEmpty,
    severity: nonEmpty ? 'info' : 'critical',
    detail: `${sizeBytes} bytes`,
  });

  const inspected = inspectZipEntries(zipBuffer);
  if (!inspected.validZip) {
    score -= 55;
    checks.push({
      name: 'APK/ZIP Binary Signature (PK\\x03\\x04)',
      passed: false,
      severity: 'critical',
      detail: 'Uploaded file is not a valid ZIP/APK archive.',
    });
  } else {
    checks.push({
      name: 'APK/ZIP Binary Signature (PK\\x03\\x04)',
      passed: true,
      severity: 'info',
      detail: `Valid APK archive container (${sizeBytes} bytes)`,
    });

    const hasManifest = inspected.entries.some((e) => e === 'AndroidManifest.xml');
    const hasDex = inspected.entries.some((e) => /^classes\d*\.dex$/i.test(e));
    const hasMetaInfSig = inspected.entries.some((e) => /^META-INF\/.+\.(RSA|DSA|EC|SF)$/i.test(e));
    const hasAnySignature = hasMetaInfSig || Boolean(inspected.hasV2SigBlock);

    if (!hasManifest) score -= 20;
    checks.push({
      name: 'AndroidManifest.xml Presence',
      passed: hasManifest,
      severity: hasManifest ? 'info' : 'high',
      detail: hasManifest ? 'AndroidManifest.xml found' : 'AndroidManifest.xml missing from APK archive',
    });

    if (!hasDex) score -= 15;
    checks.push({
      name: 'Compiled Bytecode (classes.dex)',
      passed: hasDex,
      severity: hasDex ? 'info' : 'medium',
      detail: hasDex ? 'classes.dex found' : 'No classes.dex detected in APK archive',
    });

    if (!hasAnySignature) score -= 10;
    checks.push({
      name: 'APK Signing Certificate (v1/v2+)',
      passed: hasAnySignature,
      severity: hasAnySignature ? 'info' : 'low',
      detail: inspected.hasV2SigBlock
        ? 'APK Signing Block (v2/v3) detected'
        : hasMetaInfSig
          ? 'META-INF signing certificate detected'
          : 'No v1 META-INF or v2/v3 APK Signing Block found (unsigned APK)',
    });
  }

  const abis = [...new Set(
    inspected.entries
      .map((e) => e.match(/^lib\/([^/]+)\//))
      .filter(Boolean)
      .map((m) => m[1])
  )];

  const frameworks = [];
  if (inspected.entries.some((e) => e.endsWith('libflutter.so'))) frameworks.push('Flutter');
  if (inspected.entries.some((e) => e.endsWith('libreactnativejni.so'))) frameworks.push('React Native');
  if (inspected.entries.some((e) => e.endsWith('libunity.so'))) frameworks.push('Unity');
  if (!frameworks.length && inspected.validZip) frameworks.push('Native Android (Kotlin/Java)');

  const aiAssets = inspected.entries
    .filter((e) => /\.(tflite|onnx|gguf|mlmodel|ptl)$/i.test(e) || /tensorflowlite|onnxruntime|mediapipe/i.test(e))
    .slice(0, 10);

  score = Math.max(0, Math.min(100, score));
  const criticalOrHighFail = checks.some((c) => !c.passed && (c.severity === 'critical' || c.severity === 'high'));
  const passed = !criticalOrHighFail && score >= 70;
  const status = !passed ? 'invalid' : checks.some((c) => !c.passed) ? 'warning' : 'valid';

  return {
    status,
    passed,
    score,
    summary: passed
      ? `Uploaded APK passed verification (${score}/100).`
      : `Uploaded APK verification found issues (${score}/100).`,
    metadata: {
      fileName: fileName || null,
      sizeBytes,
      sha256,
      validZipSignature: inspected.validZip,
      signedV2Plus: Boolean(inspected.hasV2SigBlock),
      packageName: inspected.manifestInsights?.packageName || null,
      permissions: inspected.manifestInsights?.permissions || [],
      permissionCount: inspected.manifestInsights?.permissionCount || 0,
      abis,
      frameworks,
      aiAssets,
      entryCount: inspected.entries.length,
      sampleEntries: inspected.entries.slice(0, 15),
    },
    checks,
    checkedAt: new Date().toISOString(),
  };
}

module.exports = {
  verifyAppTarget,
  checkAppLink,
  checkEndpointUrl,
  checkApkg,
  parseHttpUrl,
  runAppLinkTest,
  runApkTest,
};
