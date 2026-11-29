/**
 * Gmail -> /api/reply forwarder (Google Apps Script).
 *
 * Install (signed in as the SAME Gmail account the app sends from):
 *   1. script.google.com -> New project -> paste this file.
 *   2. Project Settings -> Script properties:
 *        APP_URL               = https://<your-app>.vercel.app
 *        REPLY_WEBHOOK_SECRET  = <same value as on Vercel>
 *   3. Triggers -> Add trigger -> forwardReplies -> Time-driven -> Every 5 minutes.
 *   4. Run forwardReplies once by hand to grant Gmail + external-request permissions.
 */
function forwardReplies() {
  var props = PropertiesService.getScriptProperties();
  var url = props.getProperty('APP_URL');
  var secret = props.getProperty('REPLY_WEBHOOK_SECRET');
  if (!url || !secret) throw new Error('Set APP_URL and REPLY_WEBHOOK_SECRET in Script properties.');
  var me = Session.getActiveUser().getEmail().toLowerCase();

  var threads = GmailApp.search('is:unread subject:INV newer_than:7d');
  threads.forEach(function (t) {
    t.getMessages().forEach(function (m) {
      if (!m.isUnread()) return;
      var subject = m.getSubject();
      if (!/\[INV-[^\]]+\]/.test(subject)) return;
      var from = m.getFrom();
      if (from.toLowerCase().indexOf(me) !== -1) { m.markRead(); return; } // our own sent mail
      var res = UrlFetchApp.fetch(url.replace(/\/$/, '') + '/api/reply', {
        method: 'post',
        contentType: 'application/json',
        headers: { 'x-webhook-secret': secret },
        payload: JSON.stringify({ subject: subject, from: from, body: stripQuoted(m.getPlainBody()) }),
        muteHttpExceptions: true,
      });
      var code = res.getResponseCode();
      if (code < 500) m.markRead(); // leave unread on server errors so the next run retries
      console.log(code + ' ' + subject + ' ' + res.getContentText().slice(0, 200));
    });
  });
}

// Keep only the new text of a reply, not the quoted thread below it.
function stripQuoted(text) {
  var out = [];
  var lines = String(text).split(/\r?\n/);
  for (var i = 0; i < lines.length; i++) {
    var l = lines[i];
    if (/^On .+wrote:\s*$/.test(l.trim()) || /^-{2,}\s*Original Message/i.test(l) || /^From:\s/.test(l)) break;
    if (/^>/.test(l)) continue;
    out.push(l);
  }
  return out.join('\n').trim();
}
