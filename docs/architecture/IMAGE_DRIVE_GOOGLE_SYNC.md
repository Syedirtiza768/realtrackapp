# Google Drive → Image Drive photo sync

**Last reviewed:** 2027-01-02 · **Status:** live; copying since 2026-12-21 06:20 UTC. Following
folder renames is built, not yet deployed.

The photo studio saves part photos in a private Google Drive folder ("STUDIO
IMAGES"), usually as `shift / date / part number / photos`. Every ten minutes the
backend copies new photos from there into Image Drive, as if someone had used
**Upload folder**.

## Rules

- **Part folder:** the deepest folder above a photo whose name looks like a part
  number (`resolveFolderUploadPath`, shared with `POST /image-drive/upload-folder`).
  The Image Drive folder is named after it and linked to that part number.
- **Not parts:** dates (`18 DEC 2026`, `29 AUG`, `2026-12-18`), shifts, and
  `New folder (2)` (`isContainerFolderName`). Direct folder uploads use the same
  list since this change. Before it, loose photos in a date folder were filed under
  a part number such as `18 DEC 2026`.
- **Loose photos** outside any part folder are counted on the page and not copied.
  They are picked up once they are moved into, or their folder is renamed to, a part number.
- **Settling:** a part folder waits until its newest photo is five minutes old, so an
  upload in progress or a quick rename is not caught halfway.
- **Order:** the newest part folders first; inside a part, by Drive folder and then file
  name, so a part photographed on two days (two items) keeps each day's photos together.
- **Same handling as an upload:** `ImageDriveService.storeFolderFile` stores the S3
  object, the Image Drive row and the thumbnail job for both paths. Sync thumbnail
  jobs have a lower priority than those of people's own uploads.
- **Duplicates:** the same name and size already in the part's folder counts as the
  same photo and is not downloaded. A different photo with a taken name is kept as
  `name-<8 characters of the Drive id>.jpg`.
- **Read-only on Drive:** nothing changes in Google Drive. Deleting a photo there does
  not delete the copy. A photo deleted in Image Drive does not come back, because its
  row in `google_drive_sync_files` stays. Renaming a part folder, or moving a photo to
  another part folder, is followed (below).
- Photos over the 20 MB upload limit are skipped.
- **Text files:** a `.txt` in a part folder is stored as the folder's notes (used by
  [photo listings](PHOTO_LISTINGS.md)).

## Renamed folders (2027-01-02)

Each run compares, for photos copied before, the part number their Drive folder has now
with the one recorded at copy time (`planRenames`), and applies the change before copying
(`applyRenames`, one transaction).

- The folder is renamed when no folder has the new number and all its photos go there.
  Otherwise the photos move into the folder with that number (made if needed). Sync
  records follow. When a folder is emptied, its processing job, sticker reading and
  pipeline sheet rows go with the photos, unless the target has its own.
- Stored files keep their keys, so links to them keep working. A new upload whose key
  is held by another folder's photo gets a suffix (`ImageDriveService.freeKey`).
- A rename in the last two days' photos applies within ten minutes; older ones at the
  daily full list or on **Sync now**.
- Only Drive changes count: a folder renamed by hand in Image Drive stays, unless its
  Drive folder is renamed later.
- Photos stay where they are when the new name is not a part number, when two Drive
  copies of one photo disagree, or (until a later run) while a listing is being made
  from the folder. More than 100 renames in one run applies none and shows a warning.
- Catalogue records and eBay listings are **not** edited. The page lists catalogue
  records still under an old number (renames of the last 30 days, up to 20).
- `image_drive_sync_renames` logs each change: old and new name, whether the folder was
  renamed or the photos moved, both folder ids, photo ids.

## How it runs

- Module `backend/src/image-drive-sync/`: `GoogleDriveClient` (service-account
  sign-in, read-only scope), `planSync` (pure rules), `GoogleDriveSyncService`.
- Cron `google-drive-image-sync`, every 10 minutes, one instance at a time through
  `SchedulerLeaderService`. A run takes new photos for up to 8 minutes, one at a time to
  keep memory low; the next run carries on with the rest.
- Each run lists all folders, and the photos uploaded in the last two days. Once a day, on
  **Sync now**, and until a backlog is copied, it lists all photos (54,000 took about three
  minutes), which also finds moved photos and renamed folders. Photos already in
  `google_drive_sync_files` are dropped. It does not rely
  on `modifiedTime`: for these photos that is the camera's clock.
- A failed photo is tried in five runs, then only by **Sync now**. Five failures in a
  row stop the run, because then Drive or S3 is the problem.
- The last run is kept in Redis (`image-drive:google-sync:last-run`); losing it is harmless.
- API: `GET /api/image-drive/google-sync` and `POST /api/image-drive/google-sync/run`.
- Page: a status line under the Image Drive header, hidden until the sync is set up.

## Date filter and summary

The Image Drive page filters by the studio's **day folder** (owner, 2027-01-01), so a
day shows the same part folders as Google Drive: a photo put in `28 DEC 2026` after
midnight, or days later, counts on the 28th. From 2026-12-31 until then the upload
date counted, and before that the time Omni copied the photo.

- `image_drive_assets.google_day` is the day of the nearest folder above the photo
  that is named like `28 DEC 2026` (`folderDay`). A photo in no such folder, or in
  one dated more than 60 days from the upload (a typing mistake such as last year),
  counts on its upload date: `google_uploaded_at` (Drive's `createdTime`), or
  `created_at` if it is not from Google Drive.
- A photo whose upload day differs from its folder's day counts at noon of the
  folder's day, Pakistan time.
- Google Drive can still show more folders: empty ones have no photo to copy, and
  two folders with the same name are one part folder here.
- A photo moved to another day folder follows it after the next full list.

- One SQL expression, `PHOTO_DATE` (`image-drive-asset.entity.ts`), is used by the
  filter, the summary, "sort by date" (a folder's newest photo) and the pipeline sheet.
- `created_at` still says when Omni got the photo. Sticker reading needs that to tell
  new photos from read ones, because a photo can be copied days after its upload.
- Every sync run saves the dates of the photos it lists, so the daily full list (or
  **Sync now**) fills in photos copied before the column existed. Of a photo that is
  in Google Drive twice, the first upload counts.
- A photo copied late appears on its earlier upload day. A pipeline sheet downloaded
  before that does not have it: download that day again.

- Presets All, Today, Yesterday, Last 7 days, or From and To (both days included).
- The folder list then shows only folders that got a photo in that time.
  Opening one shows all its photos.
- Summary: photos uploaded, part folders, in / not in the catalogue (folder number
  against `catalog_products.mpn`), waiting for a sheet (`photo_listing_jobs`
  status `held`), and a table by day and shift. Without a shift folder the row names the folder above the day folder (a person’s folder, or the synced root); hand uploads show "Uploaded by hand".
- Not counted: photos since deleted. Photos that did not come from Google Drive have
  no shift.

## Set up

1. In a Google Cloud project, enable the Google Drive API, create a service account
   (no project roles) and a JSON key for it.
2. Share the Drive folder with the service account's email as **Viewer**.
3. On the server set `GOOGLE_DRIVE_SERVICE_ACCOUNT_KEY` (the key file in base64 on
   one line) and `GOOGLE_DRIVE_SYNC_FOLDER_ID` (the id at the end of the folder's
   URL), then recreate the backend. Both must reach the container's `environment`.

To switch the sync off, empty either variable. To cut access, remove the service
account from the folder's sharing or delete its key.
