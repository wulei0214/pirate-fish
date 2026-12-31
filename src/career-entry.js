if (new URLSearchParams(location.search).get('view') === 'follow') {
  import('./career-v2/app.js');
} else {
  import('./career/app.js');
}
