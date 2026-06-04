const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const url = require('url');

function loadLocalEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)\s*$/);
    if (match && !process.env[match[1]]) process.env[match[1]] = match[2];
  }
}

function cleanEnv(name) {
  return (process.env[name] || '').trim().replace(/^['"]|['"]$/g, '');
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function requestJson(requestUrl) {
  return new Promise((resolve, reject) => {
    https.get(requestUrl, (apiRes) => {
      let data = '';
      apiRes.on('data', chunk => data += chunk);
      apiRes.on('end', () => {
        try {
          const json = JSON.parse(data);
          if (apiRes.statusCode >= 400) {
            reject(new Error(json.error || json.message || `SearchAPI respondeu ${apiRes.statusCode}`));
            return;
          }
          resolve(json);
        } catch (_) {
          reject(new Error(data || 'Resposta invalida da SearchAPI.'));
        }
      });
    }).on('error', reject);
  });
}

function collectImages(snapshot) {
  const urls = [];
  const add = (value) => {
    if (value && !urls.includes(value)) urls.push(value);
  };

  for (const image of snapshot?.images || []) {
    add(image.resized_image_url);
    add(image.original_image_url);
  }

  for (const card of snapshot?.cards || []) {
    add(card.resized_image_url);
    add(card.original_image_url);
    add(card.image_url);
  }

  for (const video of snapshot?.videos || []) {
    add(video.video_preview_image_url);
    add(video.thumbnail_url);
    add(video.original_image_url);
  }

  add(snapshot?.image_url);
  add(snapshot?.resized_image_url);
  add(snapshot?.original_image_url);

  return urls;
}

function adText(snapshot) {
  return snapshot?.body?.text || snapshot?.cards?.find(card => card.body)?.body || snapshot?.title || '';
}

function toLegacyAd(ad) {
  const snapshot = ad.snapshot || {};
  const adId = ad.ad_archive_id || ad.id || '';
  const title = snapshot.title || snapshot.cards?.find(card => card.title)?.title || '';
  const description = snapshot.link_description || snapshot.cards?.find(card => card.link_description)?.link_description || '';
  const images = collectImages(snapshot);

  return {
    id: adId,
    page_id: ad.page_id || snapshot.page_id || '',
    page_name: ad.page_name || snapshot.page_name || snapshot.current_page_name || 'Anunciante',
    ad_creative_bodies: adText(snapshot) ? [adText(snapshot)] : [],
    ad_creative_link_titles: title ? [title] : [],
    ad_creative_link_descriptions: description ? [description] : [],
    ad_delivery_start_time: ad.start_date || '',
    ad_delivery_stop_time: ad.end_date || '',
    ad_snapshot_url: adId ? `https://www.facebook.com/ads/library/?id=${adId}` : '',
    creative_image_url: images[0] || '',
    creative_images: images,
    impressions: ad.impressions || ad.impressions_with_index || null,
    impressions_index: ad.impressions_with_index?.impressions_index ?? null,
    collation_count: ad.collation_count || 1,
    total_active_time: ad.total_active_time || 0,
    publisher_platforms: ad.publisher_platform || snapshot.publisher_platforms || ['facebook'],
    raw: ad
  };
}

function normalizeStatus(value) {
  return ({ ACTIVE: 'active', INACTIVE: 'inactive', ALL: 'all' }[String(value || 'ACTIVE').toUpperCase()] || 'active');
}

function normalizeMedia(value) {
  return ({
    ALL: 'all',
    IMAGE: 'image',
    VIDEO: 'video',
    MEME: 'meme',
    IMAGE_AND_MEME: 'image_and_meme',
    NONE: 'none'
  }[String(value || 'ALL').toUpperCase()] || 'all');
}

loadLocalEnv();

const SEARCHAPI_KEY = cleanEnv('SEARCHAPI_KEY');
const PORT = process.env.PORT || 3000;

const server = http.createServer(async (req, res) => {
  const parsed = url.parse(req.url, true);

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  if (parsed.pathname === '/search') {
    if (!SEARCHAPI_KEY) {
      sendJson(res, 500, { error: { message: 'SEARCHAPI_KEY nao configurada.' } });
      return;
    }

    try {
      const q = parsed.query;
      const fallbackQuery = 'promo OR desconto OR oferta OR comprar OR loja';
      const params = new URLSearchParams({
        engine: 'meta_ad_library',
        api_key: SEARCHAPI_KEY,
        q: q.search_terms || (q.mode === 'validated' ? fallbackQuery : ''),
        country: q.country || 'BR',
        active_status: normalizeStatus(q.status),
        media_type: normalizeMedia(q.media),
        ad_type: 'all',
        sort_by: 'impressions_high_to_low'
      });

      if (q.start_date) params.set('start_date', q.start_date);
      if (q.end_date) params.set('end_date', q.end_date);
      if (q.after) params.set('next_page_token', q.after);

      const data = await requestJson(`https://www.searchapi.io/api/v1/search?${params}`);
      const nextToken = data?.pagination?.next_page_token || '';
      sendJson(res, 200, {
        search_information: data.search_information || {},
        data: (data.ads || []).map(toLegacyAd),
        paging: nextToken ? { next: true, cursors: { after: nextToken } } : undefined
      });
    } catch (error) {
      sendJson(res, 500, { error: { message: error.message } });
    }
    return;
  }

  if (parsed.pathname === '/' || parsed.pathname === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(fs.readFileSync(path.join(__dirname, 'index.html')));
    return;
  }

  sendJson(res, 404, { error: 'Not found' });
});

server.listen(PORT, () => {
  console.log(`AdSpyBR rodando em http://localhost:${PORT}`);
});
