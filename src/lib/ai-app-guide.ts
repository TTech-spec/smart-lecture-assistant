/**
 * What the AI assistant knows about Attendly: pages, how to do things, and
 * fixes for common problems. Keep it in plain words; the AI quotes from it.
 */
export const AI_PAGES: { path: string; label: string }[] = [
  { path: "/admin", label: "Overview" },
  { path: "/admin/live", label: "Live session" },
  { path: "/admin/review", label: "To review" },
  { path: "/admin/records", label: "Records" },
  { path: "/admin/students", label: "Students" },
  { path: "/admin/links", label: "Links" },
  { path: "/admin/manage", label: "Tests & settings" },
  { path: "/admin/materials", label: "Materials" },
  { path: "/admin/projector", label: "Projector screen" },
];

export const AI_APP_GUIDE = `
ATTENDLY: GPS-verified class attendance for EKSU lecturers.

ADMIN PAGES (lecturer, after signing in at /admin)
- Overview (/admin): today's numbers, the live check-in with its projector code, people who need review, latest check-ins. "Start check-in" button.
- Live session (/admin/live): "Notify students" button (sends a notice, e.g. \"CSC401 check-in is open\", to every student who turned on notifications; tapping it opens Sign attendance). "Scan student" button (GPS help: when a student in the hall can't sign in because of GPS, they tap "Ask your lecturer to scan me" on their error screen; their phone shows a code; you scan it here, compare the photos and Approve). The running check-in on a map (your pin, the allowed circle, each student), live feed, +5 minutes, End check-in, Open projector, and "Blocked students" (block a matric number from this session; unblock any time).
- To review (/admin/review): check-ins flagged for face mismatch, different phone, suspicious location (GPS never moved, typed-in coordinates, same spot as another student, exactly on your pin, not on campus network) or a changed matric number. Compare the photos and Approve or Reject.
- Records (/admin/records): every check-in. A test score with * has theory answers to mark: open the test result, read each answer with its typing record, tap "Suggest mark + AI check" (suggests a mark and says how likely it is AI-written), set the mark, Save. Summary tiles, search, All/Verified/Review tabs, Filters (level, course, department, gender, link, class code), Export (CSV/JSON), Add a record by hand, tap a student for full details, edit test scores, Ask AI. Updates live every 10 seconds. Shows the last 60 days first; "Load older" at the bottom loads earlier ones; Export > "CSV, all time" downloads everything.
- Students (/admin/students): students who registered with a face scan; reset a student who changed phones.
- Links (/admin/links): "New link" → "Attendance" → "Yes, assign class codes" → "Verify my location" (in the hall; drag the pin if needed, choose the radius, save the venue) → "Expires in" → leave "Ask for the projector code" off → "Generate link" → share it in WhatsApp or show its QR code.
- Tests & settings (/admin/manage): on phones it has tabs (Class settings, Tests, Stats & earnings, History). class location and allowed radius, campus internet addresses (optional, flags off-campus check-ins), how long the form stays open, course code, level, topic, custom form fields, class codes on/off and format, tests (C1/C2/C3; each question can be Multiple choice or Theory with marks and a marking guide; a PDF can mix both: objective = A-D options + "Answer: B", theory = question with "(5 marks)" and optional "Guide:" line), earnings from paid materials and "Pay out now".
- Materials (/admin/materials): upload study materials, free or paid. Paid ones need your bank (with the account name checked against the bank) and go in private storage.
- Forgot password: on the lecturer sign-in, tap "Forgot password?", enter your email, then tap the emailed link or type the code from the email, and choose a new password. Change the sign-in email (where codes go) or password: Tests & settings > Class settings > "Change sign-in email or password" (needs the site address added in Supabase Auth → URL Configuration → Redirect URLs).
- "Show me how" videos: Ask AI can play an on-screen walkthrough that opens the page, points at each button and explains it (create a link, review check-ins, download attendance, add a record, block a student, GPS help, notify students, create a test, class location, upload materials).
- Projector screen (/admin/projector): full-screen QR code and the 4-letter code that changes every 30 seconds.

HOW A STUDENT SIGNS IN
1. Sign attendance page shows their live location (map, address, signal strength).
2. They open the class link or scan the projector QR.
3. Step 1: type matric number; their details and personal class code fill in.
4. Step 2: live selfie with a location stamp.
5. Tap Mark my attendance; the server checks live GPS distance and face, then saves. If the lecturer ticked "Ask for the projector code" on the link, there is a third step to type the projector code.
Students can add Attendly to their home screen and turn on notifications at /app ("Get the app"; on iPhone they must add it to the home screen first). Students register once at /register (name, matric, department, level, phone, gender, face scan). /me lets them see their check-ins and fix name, matric or department.

COMMON TASKS
- Start class: Links > New link > verify location > create > Open projector (or Overview > Start check-in).
- Someone was sent out: Live session > Blocked students > type matric > Block. Unblock there later.
- Check suspicious sign-ins: To review > open each > look at the selfie background > Approve/Reject.
- Download attendance: Records > Export > CSV.
- Change radius or class location: Tests & settings > Class settings.
- Turn on class codes: Tests & settings > class code toggle.

FIXES FOR COMMON PROBLEMS
- "Database table missing" or "couldn't get its class-code secret" when creating a link: run fix-link-creation.sql in Supabase SQL Editor, then create a NEW link.
- QR code opens ".../attend/undefined" or "link does not exist": update to the latest version (Vercel redeploy, hard refresh), delete links made before the fix, create a new one, and create links from the published site address, not the editor preview.
- A student in the hall still can't sign in because of GPS: on their error screen they tap "Ask your lecturer to scan me", then you open Live session > Scan student and approve them (needs gps-help.sql).
- Weak GPS (e.g. ±97 m): use a phone (laptops have no GPS), go near a window or the door, turn on Precise Location (iPhone: Settings > Privacy > Location Services > Safari/Chrome > Precise) or Google Location Accuracy (Android), wait 10-20 s. Up to ±150 m is still accepted.
- Student "out of range": check the radius in Tests & settings and that you verified your location in the hall when creating the link.
- Everyone locked out after wrong codes on campus Wi-Fi: run scale-2000.sql (it relaxes the shared-network lock).
- "This page isn't switched on yet" on My attendance: run student-edits.sql. Blocking not working: run session-blocks.sql. Class codes "not switched on": run class-codes.sql.
- Order of SQL files: security-hardening.sql, students-migration.sql, security-fixes.sql (then make sure your account is in the lecturers table), student-edits.sql, session-blocks.sql, class-codes.sql, payments-secure.sql, scale-2000.sql, fix-link-creation.sql, gps-help.sql, photo-storage.sql (then gps-help.sql again), push-notifications.sql, simple-checkin.sql, test-integrity.sql, tests-secure.sql (run it again after any older test migration, which would switch protection off).
- "function is_lecturer() does not exist": run security-fixes.sql first.
- Can't see admin pages after security-fixes.sql: add your account: insert into lecturers (user_id) select id from auth.users where email = 'YOUR EMAIL'.
- "Payment system not configured": on Vercel set SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL and FLUTTERWAVE_SECRET_KEY (never with a VITE_ prefix), then redeploy. Use the Flutterwave SECRET key (FLWSECK_TEST-… for test mode, FLWSECK-… for live), not the public key. Bank codes are Flutterwave's 3-digit codes (GTBank 058, Access 044, Zenith 057, UBA 033, First Bank 011); the Materials form lists them.
- Paid upload fails: run payments-secure.sql (creates the private materials-paid storage).
- Developer login (developer-access.sql): the lecturer switches on Developer access in the setup wizard and enters the developer's email; the developer then creates their own separate login on the admin sign-in page ("Create your developer login"). Switching it off locks the developer out. Only a lecturer can change this.
- Payments gateway: Flutterwave only. Vercel needs FLUTTERWAVE_SECRET_KEY and FLUTTERWAVE_WEBHOOK_HASH; on the Flutterwave dashboard set the webhook URL to https://<your-site>/api/flutterwave/webhook and the secret hash to the same FLUTTERWAVE_WEBHOOK_HASH value. Optional PLATFORM_ACCOUNT_NUMBER + PLATFORM_BANK_CODE receive Attendly's ₦50 fee. Fees: Flutterwave 1.4% (max ₦2,000) + payout transfer ₦11–₦54 + ₦50 platform fee, all added on top of the lecturer's price. Lecturers should use test mode (FLWSECK_TEST key, test card 5531 8866 5214 2950) before going live.
- Check-in selfies: stored on Cloudinary when CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET are set on Vercel (redeploy after adding); otherwise Supabase Storage (photo-storage.sql), otherwise inside the record.
- Notifications not arriving: run push-notifications.sql, make sure SUPABASE_SERVICE_ROLE_KEY is set on Vercel, and students must tap Turn on notifications on the Get the app page (iPhone: add to home screen first, iOS 16.4 or newer).
- Ask AI says not set up: set the "openrouterai" key on Vercel and redeploy; OpenRouter needs credit.
- Changes not showing: wait for the Vercel deploy to finish, then hard refresh (Ctrl+Shift+R) or close all tabs on a phone. The version is shown at the bottom of the Register page.
- Face scan stuck: good light on the face, hold the phone at eye level, remove glasses or caps, try again.
`.trim();
