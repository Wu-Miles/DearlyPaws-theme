const ALLOWED_MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/heic': 'heic',
  'image/heif': 'heif',
};

const EXT_TO_MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
};

const DEFAULT_MAX_FILE_SIZE_MB = 15;

function getCorsHeaders(request, env) {
  const configured = (env.ALLOWED_ORIGINS || '*').trim();
  const requestOrigin = request.headers.get('Origin') || '';

  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
  };

  if (configured === '*') {
    headers['Access-Control-Allow-Origin'] = '*';
    return { allowed: true, headers };
  }

  const allowedList = configured
    .split(',')
    .map((origin) => origin.trim().replace(/\/$/, ''))
    .filter(Boolean);

  if (!requestOrigin) {
    // 非浏览器请求（如 curl / Postman）不带 Origin
    return { allowed: true, headers };
  }

  const normalizedOrigin = requestOrigin.replace(/\/$/, '');
  if (allowedList.includes(normalizedOrigin)) {
    headers['Access-Control-Allow-Origin'] = normalizedOrigin;
    headers['Vary'] = 'Origin';
    return { allowed: true, headers };
  }

  return { allowed: false, headers };
}

function jsonResponse(payload, status, corsHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...corsHeaders,
    },
  });
}

function resolveFileType(file) {
  const rawMime = (file.type || '').toLowerCase().trim();
  if (ALLOWED_MIME_TO_EXT[rawMime]) {
    return {
      contentType: rawMime === 'image/jpg' ? 'image/jpeg' : rawMime,
      ext: ALLOWED_MIME_TO_EXT[rawMime],
    };
  }

  // 部分手机浏览器（如 iOS HEIC）可能不带 MIME 类型，回退检查扩展名
  const name = typeof file.name === 'string' ? file.name.toLowerCase() : '';
  const match = name.match(/\.([a-z0-9]+)$/);
  if (match) {
    const ext = match[1];
    if (EXT_TO_MIME[ext]) {
      return {
        contentType: EXT_TO_MIME[ext],
        ext: ext === 'jpeg' ? 'jpg' : ext,
      };
    }
  }

  return null;
}

function buildObjectKey(ext) {
  const now = new Date();
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  const day = String(now.getUTCDate()).padStart(2, '0');
  return `uploads/${year}/${month}/${day}/${crypto.randomUUID()}.${ext}`;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const { allowed, headers: corsHeaders } = getCorsHeaders(request, env);

    if (request.method === 'OPTIONS') {
      if (!allowed) {
        return jsonResponse({ ok: false, error: 'Origin not allowed' }, 403, corsHeaders);
      }
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    if (request.method === 'GET' && url.pathname === '/health') {
      return jsonResponse({ ok: true, service: 'dearlypaws-photo-upload' }, 200, corsHeaders);
    }

    if (request.method !== 'POST' || (url.pathname !== '/upload' && url.pathname !== '/')) {
      return jsonResponse({ ok: false, error: 'Not found' }, 404, corsHeaders);
    }

    if (!allowed) {
      return jsonResponse({ ok: false, error: 'Origin not allowed' }, 403, corsHeaders);
    }

    if (!env.UPLOADS_BUCKET) {
      return jsonResponse({ ok: false, error: 'R2 bucket binding UPLOADS_BUCKET is missing' }, 500, corsHeaders);
    }

    const baseUrl = (env.PUBLIC_BASE_URL || '').trim().replace(/\/$/, '');
    if (!baseUrl) {
      return jsonResponse({ ok: false, error: 'PUBLIC_BASE_URL is not configured' }, 500, corsHeaders);
    }

    const contentTypeHeader = (request.headers.get('Content-Type') || '').toLowerCase();
    if (!contentTypeHeader.includes('multipart/form-data')) {
      return jsonResponse(
        { ok: false, error: 'Expected multipart/form-data with a "file" field' },
        400,
        corsHeaders
      );
    }

    let formData;
    try {
      formData = await request.formData();
    } catch {
      return jsonResponse({ ok: false, error: 'Invalid multipart form data' }, 400, corsHeaders);
    }

    const file = formData.get('file');
    if (!file || typeof file === 'string' || typeof file.arrayBuffer !== 'function') {
      return jsonResponse({ ok: false, error: 'Missing image file in form field "file"' }, 400, corsHeaders);
    }

    const fileType = resolveFileType(file);
    if (!fileType) {
      return jsonResponse(
        { ok: false, error: 'Unsupported file type. Please upload JPG, PNG, WebP, or HEIC/HEIF.' },
        400,
        corsHeaders
      );
    }

    const maxMb = Number(env.MAX_FILE_SIZE_MB) || DEFAULT_MAX_FILE_SIZE_MB;
    const maxBytes = maxMb * 1024 * 1024;
    if (file.size <= 0) {
      return jsonResponse({ ok: false, error: 'Uploaded file is empty' }, 400, corsHeaders);
    }
    if (file.size > maxBytes) {
      return jsonResponse(
        { ok: false, error: `File is too large. Maximum allowed size is ${maxMb} MB.` },
        413,
        corsHeaders
      );
    }

    const key = buildObjectKey(fileType.ext);
    const body = await file.arrayBuffer();

    try {
      await env.UPLOADS_BUCKET.put(key, body, {
        httpMetadata: {
          contentType: fileType.contentType,
          cacheControl: 'public, max-age=31536000, immutable',
        },
        customMetadata: {
          originalName: encodeURIComponent((file.name || `photo.${fileType.ext}`).slice(0, 120)),
        },
      });
    } catch (error) {
      console.error('R2 upload failed:', error);
      return jsonResponse({ ok: false, error: 'Failed to store uploaded photo' }, 500, corsHeaders);
    }

    return jsonResponse(
      {
        ok: true,
        key,
        url: `${baseUrl}/${key}`,
        contentType: fileType.contentType,
        size: file.size,
      },
      200,
      corsHeaders
    );
  },
};
