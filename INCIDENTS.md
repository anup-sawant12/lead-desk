# Lead Desk - Incident Report

## Incident 1 - Missing Leads in Daily Summary

### Problem

Some leads submitted during the night were missing from the next morning's summary email.

### How I Reproduced It

I checked how the start and end times were calculated in the `digestWindow()` function. I found that the start time depended on the server's timezone, which could cause leads submitted during the early morning hours to be missed.

### Root Cause

The start time was created without specifying a timezone, while the end time explicitly used IST. The code assumed that the server would follow IST because it was running in the Mumbai region.

### Fix Implemented

I added the `+05:30` offset to the start time so that both timestamps follow IST regardless of where the server is running.

### Regression Test

I added a test that runs with the UTC timezone and checks whether the start and end times correctly represent yesterday in IST.

### Files Changed

- `server/lib/digest.js`
- `test/leads.test.js`

---

## Incident 2 - Leads Today Counter Resets to Zero

### Problem

The dashboard showed zero leads after restarting the server, even though enquiries had already been submitted.

### How I Reproduced It

I submitted a few enquiries and checked the count on the dashboard. After restarting the backend, the count dropped to zero. I checked the database and found that the leads were still present.

### Root Cause

The application was storing the lead count in a JavaScript variable called `leadsToday`. Every time the server restarted, this variable was initialized to zero.

I also noticed that the counter was reset for a new day only when another enquiry was submitted.

### Fix Implemented

I removed the counter variable and calculated the number of leads directly from the database using `COUNT(*)`.

Since the timestamps are stored in UTC, I converted them to IST while comparing dates.

### Regression Test

I added a test that creates a new application instance with an existing database and checks whether the dashboard returns the correct number of leads for the day.

### Files Changed

- `server/app.js`
- `test/leads.test.js`

---

## Incident 3 - Slow Loading of Leads List

### Problem

The leads page was taking longer to load as the number of leads increased.

### How I Reproduced It

I opened the Leads page and checked the API response time using the Network tab in Chrome DevTools. With 266 leads, the request took around 70 ms.

While going through the backend code, I noticed that database queries were being executed inside a `.map()` loop.

### Root Cause

After fetching the leads, the application was making additional queries for each lead to get the owner's name and the number of notes.

This caused the number of queries to grow as more leads were added. This is commonly known as the N+1 query problem.

### Fix Implemented

I removed the database queries from the `.map()` loop and used `LEFT JOIN`, `COUNT()` and `GROUP BY` to fetch the required information in a single query.

I used `LEFT JOIN` so that leads without an owner or notes would still appear in the list.

### Performance Improvement

I checked the response time again using Chrome DevTools with the same number of leads.

| Metric | Before Fix | After Fix |
|--------|------------|-----------|
| Response Time | 70 ms | 12 ms |
| Lead Retrieval Queries | Up to 533 | 1 |

The response time improved by approximately 83% in this comparison.

### Regression Test

I added a test that inserts 300 leads and checks how many SQL statements are prepared while fetching the list.

### Files Changed

- `server/app.js`
- `test/leads.test.js`

---

## Incident 4 - Unauthorized Cross-Team Lead Access

### Problem

A Sales Manager was able to view leads belonging to the Accounts team.

### How I Reproduced It

I checked how leads were filtered for different roles and went through the `leadScope()` function in `access.js`.

I noticed that managers and admins were given the same access.

### Root Cause

Both roles shared the same condition, which returned `1 = 1` in the SQL query. Since this condition is always true, managers could see leads from every team.

### Fix Implemented

I separated the conditions for admins and managers.

Admins can still view all leads, while managers can only view leads belonging to their own team. I kept the existing member access rules unchanged.

### Regression Test

I added a test with a Sales Manager and two leads, one from Sales and another from Accounts. The test checks that only the Sales lead is returned.

### Files Changed

- `server/lib/access.js`
- `test/leads.test.js`

---

## Incident 5 - Missing Notes After Database Migration

### Problem

Existing notes were showing up empty after the latest database migration.

### How I Reproduced It

I first checked the API responsible for adding and fetching notes. I noticed that new notes were being saved in both the `body` and `content` columns, but the API was reading only from `content`.

I then checked the latest migration to understand how the existing notes were transferred.

### Root Cause

The migration added a new `content` column and used the following query to copy the old notes.

    UPDATE notes SET content = body WHERE content IS NOT NULL;

Since the newly added column contained NULL values, none of the existing notes were copied.

### Fix Implemented

I changed the condition to `IS NULL` so that the existing notes would be copied into the new column.

    UPDATE notes SET content = body WHERE content IS NULL;

This also ensures that any content already present in the new column is preserved.

### Regression Test

I added a test that inserts a note before the migration runs and checks whether the same note is available in the `content` column after migration.

### Files Changed

- Notes migration SQL file
- `test/leads.test.js`

---

## Incident 6 - Duplicate Leads and Thank-You Emails

### Problem

Some users received the thank-you email twice, and their enquiries appeared more than once in the leads list.

### How I Reproduced It

I checked what happens when the same enquiry is submitted multiple times before the first request finishes.

The form already generated a submission ID, but the submit button remained enabled while the request was being processed. I also found that the backend did not check whether the same submission had already been processed.

### Root Cause

Each request was treated as a new enquiry, even when it had the same submission ID.

The backend was also sending the thank-you email before inserting the lead into the database. This meant that even if a duplicate insertion was rejected, an extra email could still be sent.

### Fix Implemented

On the frontend, I added a loading state and disabled the submit button while the request was being processed.

On the backend, I used the submission ID to handle duplicate requests. I added a unique index for the submission ID and used `ON CONFLICT(submission_id) DO NOTHING` while inserting leads.

I also moved the email sending logic after the database insertion. If the submission already exists, the backend returns the existing lead ID without sending another email.

### Regression Test

I added a test that sends two requests simultaneously with the same submission ID and checks whether only one lead is created and both requests return the same lead ID.

### Files Changed

- `EnquiryForm.jsx`
- `server/app.js`
- Submission ID migration SQL file
- `test/leads.test.js`

---

## Test Summary

| Incident | Before Fix (Expected) | After Fix (Last Tested) |
|----------|-----------------------|-------------------------|
| Missing leads in daily summary | Fail | Pass |
| Leads today counter resets | Fail | Pass |
| Slow loading of leads list | Fail | Pass |
| Cross-team lead access | Fail | Pass |
| Missing notes after migration | Fail | Pass |
| Duplicate submissions | Fail | Pass |

## Running Tests

Run the following command from the project root.

     node --test test/leads.test.js