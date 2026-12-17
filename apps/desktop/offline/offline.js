// Checks that the web app answers, then opens it. Without a connection it says so, with Try again.
// window.__BETAI_DESKTOP__ is set by the desktop shell (src-tauri/src/main.rs) before this runs.
(function () {
  var shell = window.__BETAI_DESKTOP__;
  var status = document.getElementById('status');
  var offline = document.getElementById('offline');
  var retry = document.getElementById('retry');

  function showOffline() {
    status.textContent = 'You are offline.';
    offline.hidden = false;
    retry.hidden = false;
    retry.disabled = false;
  }

  function open() {
    if (!shell || !shell.appUrl) {
      status.textContent = 'This copy of bet-ai has no address to open. Download it again from the Get the app page.';
      return;
    }
    status.textContent = 'Opening bet-ai.';
    offline.hidden = true;
    retry.hidden = true;
    var done = false;
    var timer = setTimeout(function () {
      if (!done) { done = true; showOffline(); }
    }, 15000);
    // no-cors: the answer is unreadable, but it only resolves when the server could be reached.
    fetch(shell.appUrl + '/config.json', { mode: 'no-cors', cache: 'no-store' })
      .then(function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        window.location.replace(shell.appUrl + '/');
      })
      .catch(function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        showOffline();
      });
  }

  retry.addEventListener('click', function () {
    retry.disabled = true;
    open();
  });
  open();
})();
