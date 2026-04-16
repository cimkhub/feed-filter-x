<p align="center">
  <img src="icons/icon128.png" alt="FeedFilter icon" width="96" height="96">
</p>

<h1 align="center">FeedFilter</h1>

<p align="center">
  <strong>AI-powered noise control for X.</strong><br>
  Keep the signal. Blur the sludge.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Chrome-Manifest%20V3-0f172a?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Chrome Manifest V3">
  <img src="https://img.shields.io/badge/X-Timeline%20Filtering-111827?style=for-the-badge&logo=x&logoColor=white" alt="X timeline filtering">
  <img src="https://img.shields.io/badge/OpenRouter-Your%20Key%2C%20Your%20Model-1d4ed8?style=for-the-badge" alt="OpenRouter">
  <img src="https://img.shields.io/badge/Local--First-No%20Backend-065f46?style=for-the-badge" alt="Local-first">
</p>

<p align="center">
  FeedFilter is a Chrome extension that watches the posts in your X timeline, classifies them with your chosen AI model, and either shows or blurs them based on the categories you choose.
</p>

<p align="center">
  <img src="docs/assets/feedfilter-demo.gif" alt="FeedFilter demo on X" width="360">
</p>

<p align="center">
  <a href="docs/assets/feedfilter-demo.mp4"><strong>Watch the full demo video</strong></a>
  ·
  <a href="Twitter.mov">Original source clip</a>
</p>

> [!NOTE]
> GitHub repository pages do not reliably embed `.mov` files inline, so this README uses an animated preview generated from your demo video and links to the full clip above.

## What FeedFilter Actually Does

FeedFilter sits directly inside the X feed and processes visible posts as you scroll. It extracts the text, sends a classification request directly from your browser to OpenRouter using your own API key, then applies your rules in-place.

That means:

- you choose which categories stay visible and which get blurred
- you choose the model
- you can keep your API key private to the current session or store it persistently
- the extension works without a custom backend server
- filtered posts can still be revealed with a single click

## Why It Feels Good To Use

| | |
|---|---|
| **Fast onboarding** | First-run setup walks users through API key storage, model choice, and category defaults. |
| **Useful defaults** | Tech, business, AI, science, and other stay visible by default; lower-signal categories start blurred. |
| **Per-post control** | Users can instantly `Peek` any blurred post instead of fully disabling filters. |
| **Customizable classification** | Each category can be tuned with custom prompt text. |
| **Stats built in** | The popup shows both current-session and all-time counts for passed vs. filtered posts. |
| **No hosted backend** | Requests go straight from the browser to OpenRouter with the user’s own credentials. |

## Features

- Live AI classification while scrolling on `x.com` and `twitter.com`
- Twelve built-in content categories
- Batch classification with retries and caching
- Blur overlay with on-demand reveal
- Model picker with fast and capable options
- Session-only or persistent API key storage
- Custom prompt editing per category
- Session and lifetime filtering stats
- Privacy policy included in the repo

## How It Works

1. FeedFilter detects posts in the visible X timeline.
2. The content script extracts the text for each post.
3. The background worker sends a batched classification request to OpenRouter.
4. The extension maps each result to a category.
5. Posts in allowed categories remain visible; blocked categories are blurred in place.

## Install It

1. Download or clone this repository.
2. Open `chrome://extensions` in Chrome.
3. Enable `Developer mode`.
4. Click `Load unpacked`.
5. Select this project folder.
6. Pin `FeedFilter` so the popup is easy to reach.

## Set It Up

1. Open the FeedFilter popup.
2. Choose how to store your API key.
   - `Private (session only)` keeps it in session storage until the browser closes.
   - `Convenient (persistent)` keeps it locally in Chrome sync storage.
3. Paste your OpenRouter API key.
4. Pick a model.
5. Review the default category toggles.
6. Finish onboarding.

If you do not already have an API key, create one at [OpenRouter](https://openrouter.ai/keys).

## Use It On X

1. Open `https://x.com`.
2. Scroll your home timeline normally.
3. FeedFilter will classify newly visible posts automatically.
4. Blurred posts stay muted until you click `Peek`.
5. Open the popup anytime to:
   - change categories
   - switch models
   - edit custom prompts
   - toggle the extension on or off
   - review filtering stats

## Default Categories

| Category | Default |
|---|---|
| `tech` | Show |
| `business` | Show |
| `ai` | Show |
| `science` | Show |
| `politics` | Blur |
| `personal` | Blur |
| `erotic` | Blur |
| `outrage` | Blur |
| `promo` | Blur |
| `entertainment` | Blur |
| `sports` | Blur |
| `other` | Show |

## Models Included In The UI

- `Gemini 2.5 Flash-Lite Nitro` for the fastest default experience
- `GPT-4.1 Nano`
- `GPT-5 Nano`
- `GPT-5.4 Nano`
- `Gemini 2.5 Flash`
- `OpenRouter Free`

## Privacy

FeedFilter is designed to be local-first:

- post text is read in the browser
- classification requests are sent directly from the browser to OpenRouter
- there is no FeedFilter backend server in the middle
- API keys are stored according to the user’s selected storage mode

For the full policy, see [privacy.html](privacy.html).

## Project Structure

```text
manifest.json      Chrome extension manifest
content.js         Feed detection, extraction, blur/reveal behavior
background.js      OpenRouter requests, batching, retry logic, stats
popup.html         Popup UI shell
popup.js           Onboarding, settings, categories, stats
content.css        Feed overlay and blur styling
privacy.html       Privacy policy
docs/assets/       README media assets
```

## Who This Is For

FeedFilter is for people who still want the value of X but do not want their timeline dominated by outrage, self-promo, politics, meme sludge, or whatever else is wasting attention that day.

If you want a timeline that feels more intentional without manually curating every account, this is the point of the project.
