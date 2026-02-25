const slugifyLib = require('slugify');

function slugify(text) {
  return slugifyLib(text, { lower: true, strict: true });
}

function buildAbsoluteUri(req, relativePath) {
  if (!relativePath) return null;
  if (relativePath.startsWith('http')) return relativePath;
  const protocol = req.protocol;
  const host = req.get('host');
  
  // Ensure path has /media/ prefix for media files
  let path = relativePath;
  if (!path.startsWith('/media/') && !path.startsWith('media/')) {
    // Add /media/ prefix for paths like "products/..." or "categories/..."
    path = `/media/${path.startsWith('/') ? path.slice(1) : path}`;
  } else if (path.startsWith('media/')) {
    path = '/' + path;
  }
  
  return `${protocol}://${host}${path}`;
}

function getWatchPref(req) {
  const watchPref = req.headers['x-watch-pref'] || 'authentic';
  return watchPref !== 'replica';
}

module.exports = { slugify, buildAbsoluteUri, getWatchPref };
