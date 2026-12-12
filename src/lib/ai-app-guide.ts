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
- Face help (/admin/face-help): students whose face check failed 3 times send their live scan here. Compare it with the face on file: "It's them" replaces the old face and notifies the student; "Not them" changes nothing and blocks that number from asking again for 24 hours.
- Links (/admin/links): "New link" → "Attendance" → "Yes, assign class codes" → "Verify my location" (in the hall; drag the pin if needed, choose the radius, save the venue) → "Expires in" → leave "Ask for the projector code" off → "Generate link" → share it in WhatsApp or show its QR code.
- Class online or students not in the hall: on "New link", answer "Check that students are in the hall?" with "No, from anywhere". No need to verify your location. Students still turn on their location (it's stamped on the live photo) and the face check works as usual; location flags are ignored for that link.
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
- Notifications not arriving: make sure SUPABASE_SERVICE_ROLE_KEY is set on Vercel (no SQL is needed), and students must tap Turn on notifications on the Get the app page (iPhone: add to home screen first, iOS 16.4 or newer).
- Ask AI says not set up: set the "openrouterai" key on Vercel and redeploy; OpenRouter needs credit.
- Changes not showing: wait for the Vercel deploy to finish, then hard refresh (Ctrl+Shift+R) or close all tabs on a phone. The version is shown at the bottom of the Register page.
- Face scan stuck: good light on the face, hold the phone at eye level, remove glasses or caps, try again.
`.trim();


/** Pages the student helper may send a student to. */
export const STUDENT_PAGES: { path: string; label: string }[] = [
  { path: "/attendance", label: "Sign my attendance" },
  { path: "/check-profile", label: "Check my profile" },
  { path: "/register", label: "Register" },
  { path: "/me", label: "My attendance" },
  { path: "/profile-photo", label: "Profile picture" },
  { path: "/app", label: "Get the app" },
  { path: "/notifications", label: "Notifications" },
  { path: "/materials", label: "Materials" },
  { path: "/report", label: "Report a problem" },
];

/** What the student helper knows. Plain words; the AI answers only from this. */
export const STUDENT_GUIDE = `
ATTENDLY FOR STUDENTS (EKSU class attendance)

PAGES
- Home (/): "Sign my attendance", "Register once", "Check my profile", and a menu with My attendance, Profile picture, Materials, Get the app, Report a problem.
- Sign my attendance (/attendance): shows your live location. You sign in from the class link or by scanning the QR code on the projector.
- Register (/register): for students NOT yet on the lecturer's list. Asks name, matric or UTME number, department, level, phone, gender, profile picture, then a face scan. If your number is already on file, a box pops up saying "You're already registered" and shows what is left on your profile; tap "Finish now".
- Check my profile (/check-profile): type your matric or UTME number to see what is missing (gender, level, face scan, profile picture, matric number) and finish it one step at a time.
- My attendance (/me): see your check-ins and ask to correct your name, matric number or department.
- Profile picture (/profile-photo): add or retake your picture; a quick live face scan proves it is you.
- Get the app (/app): install Attendly on your phone and turn on notifications.
- Notifications (/notifications): every notice your lecturer sent and reminders about your profile. Tapping a notification on your phone opens this page.
- Report a problem (/report): chat with your lecturer about a problem. You can send pictures.

HOW TO SIGN ATTENDANCE
1. Be inside the lecture hall. Open the class link or scan the QR code on the projector.
2. Type your matric number (or UTME number if you have no matric number yet). Your details fill in.
3. Take the live selfie.
4. Tap "Mark my attendance". The app checks your location and your face, then saves.
5. If your lecturer asks for it, type the 4-letter code shown on the projector. It changes every 30 seconds, so type the one showing now.

COMMON PROBLEMS AND FIXES
- Weak location / GPS, or "out of range" while you are in the hall: use a phone, not a laptop. Go near a window or the door. Turn on Precise Location (iPhone: Settings > Privacy > Location Services > Safari or Chrome > Precise Location on. Android: Location > Location accuracy on). Wait 10 to 20 seconds and try again. If it still fails, tap "Ask your lecturer to scan me" on the error screen and show your lecturer.
- Location permission blocked: allow location for the browser in your phone settings, then reload the page.
- Face not matching / face scan stuck: bright light on your face, hold the phone at eye level, remove glasses, cap or face mask, only you in the picture, hold still and then turn your head when asked. If it fails 3 times, a button "Ask my lecturer to check my face" appears: tap it, the lecturer compares the scan with the face on file, and the student gets a notification when it is confirmed. Using another phone does not help, because the problem is the old face on file.
- "You're already registered" / "This number is already registered": do not register again. Tap "Finish now" in the box, or open Check my profile and type your number.
- "This phone is already registered": one phone holds one student. If the phone is yours, ask your lecturer to reset it.
- "This face is already registered": one face goes with one matric number. If it is a mistake, tell your lecturer.
- Where to add a matric number: Check my profile > "Add your matric number". The UTME (JAMB) number is NOT a matric number; the matric number is the one the school gives you after admission. You can tap "I'll add it later".
- "This is not the phone linked to your record": add your matric number from the same phone you verified your face with. Changed phones? Ask your lecturer to add it or reset your phone.
- Changed or lost phone: your lecturer must reset your phone on their side. Tell them, or use Report a problem.
- Wrong name, matric number or department: My attendance > ask for a correction; your lecturer approves it.
- Camera not opening: allow the camera for the browser in phone settings, close other apps using the camera, reload.
- Projector code wrong: it changes every 30 seconds; type the newest one.
- Link says expired or does not exist: ask your lecturer for the new link or scan the QR code again.
- Install on phone: Android (Chrome): Get the app > Install. iPhone (Safari): tap Share, then "Add to Home Screen", then open Attendly from the home screen.
- Notifications: Get the app > "Turn on notifications". On iPhone you must add the app to the home screen first (iOS 16.4 or newer).
- Page looks old or a button is missing: close the app or all tabs and open it again.
- Anything else, or nothing above works: Report a problem and your lecturer will reply in the chat.

RULES THE APP WILL NOT BEND
- You must be in the hall. Nobody can sign for you and the helper cannot mark attendance, change records or skip the face or location check.
`.trim();
