// Contact form backend for maplegardenwellbeing.co.uk.
//
// This is NOT deployed automatically — it's a copy of the script pasted into
// the Google Sheet ("Maple Garden — Contact Enquiries", owned by
// maplegardenwellbeing@gmail.com) via Extensions → Apps Script. There is no
// clasp/API link between this repo and that project, so if you change this
// file, you must also paste the change into the Sheet's script editor and
// redeploy: Deploy → Manage deployments → edit → New version (saving alone
// does not update the live /exec URL that the Worker posts to).
//
// Visitors never post here directly. contact.html submits to the site's
// Cloudflare Worker (/api/contact in src/worker.js), which checks Cloudflare
// Turnstile and then forwards the enquiry with a shared secret. That secret
// lives in this project's Script Properties (Project Settings → Script
// properties → CONTACT_FORM_SECRET), never in this file, and must match the
// Worker's CONTACT_FORM_SECRET. Anything without it, such as spam bots that
// harvested this /exec URL back when it was in the page source, is ignored.
//
// Row layout in the sheet: Timestamp | Name | Email | Phone | Gender | Treatment | Message

function doPost(e) {
  var p = e.parameter || {};

  var secret = PropertiesService.getScriptProperties().getProperty('CONTACT_FORM_SECRET');
  if (!secret || p._secret !== secret) {
    return ContentService.createTextOutput('forbidden');
  }

  var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
  var row = sheet.getLastRow() + 1;

  // Force the Phone column to plain text before writing so Sheets doesn't
  // auto-convert the value to a number and strip a leading 0 or mangle it.
  sheet.getRange(row, 4).setNumberFormat('@');

  sheet.getRange(row, 1, 1, 7).setValues([[
    Utilities.formatDate(new Date(), 'Europe/London', 'dd/MM/yyyy HH:mm:ss'),
    p.Name || '',
    p.Email || '',
    p.Phone || '',
    p.Gender || '',
    p.Treatment || '',
    p.Message || ''
  ]]);

  MailApp.sendEmail({
    to: 'maplegardenwellbeing@gmail.com',
    replyTo: p.Email || '',
    subject: 'New enquiry from Maple Garden website',
    body: 'Name: ' + (p.Name || '') + '\n' +
          'Email: ' + (p.Email || '') + '\n' +
          'Phone: ' + (p.Phone || '') + '\n' +
          'Gender: ' + (p.Gender || '') + '\n' +
          'Treatment: ' + (p.Treatment || '') + '\n\n' +
          'Message:\n' + (p.Message || '')
  });

  // The Worker treats exactly "ok" as confirmation that the enquiry was saved.
  return ContentService.createTextOutput('ok');
}

function doGet() {
  return ContentService.createTextOutput('This endpoint only accepts POST submissions.');
}
