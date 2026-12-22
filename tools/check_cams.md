# Re-checking the bundled webcams

The list in `src/ge/constants/worldcamsFeeds.js` goes stale: on 22 Dec 2026, 355 of 659 YouTube webcams were no longer live.
To re-check, open any `https://www.youtube.com/` page in a desktop browser, open the developer console and, for each video ID, POST to
`/youtubei/v1/player` with `{"videoId": ID, "context": {"client": {"clientName": "WEB", "clientVersion": "2.20241201.00.00"}}}`.
Keep the IDs whose `videoDetails.isLive` is `true` (the `playabilityStatus` of live videos is often "The page needs to be
reloaded" in this kind of request — that is expected). Write them to `tools/yt_live_<date>.txt` as `videoId channelId` lines.
HLS streams: play each `.m3u8` with hls.js and keep the ones that reach `playing`.
