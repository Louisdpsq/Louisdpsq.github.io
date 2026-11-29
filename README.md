# Portfolio — Louis Dupasquier-Meynard

Static website (HTML, CSS, JavaScript). No build step, no backend, no dependencies to install.

## Structure

```
index.html                         Homepage
projects/
  squash-ball-launcher.html
  billiard-game-analysis.html
  firelab.html
assets/
  css/style.css                    All styles
  js/pdf-viewer.js                 Embedded PDF viewer (PDF.js from jsDelivr)
  images/                          Project images (add later)
  documents/                       CV and technical report
  videos/                          Demonstration videos
.nojekyll                          Tells GitHub Pages to serve files as they are
```

## Adding or replacing content

| What | Where |
| --- | --- |
| CV | `assets/documents/cv.pdf` |
| Project images (16:9, cropped to fill) | `assets/images/squash-ball-launcher.webp`, `billiard-game-analysis.webp`, `firelab.webp` |
| FireLab demo video | save as `assets/videos/firelab-demo.mp4`, then uncomment the `<video>` block marked `VIDEO` in `projects/firelab.html` |
| Project GitHub links | each project page has a commented block marked `PROJECT GITHUB LINK`; uncomment it and set the URL |

Missing images are fine: the grey box stays in place.

GitHub refuses files over 100 MB. Compress videos before adding them if needed.

## Publishing on GitHub Pages

1. Push the contents of this folder to a repository (for a root URL, name it `Louisdpsq.github.io`).
2. Repository settings → Pages → Source: "Deploy from a branch", branch `main`, folder `/ (root)`.
3. The site appears at `https://louisdpsq.github.io/` (or `https://louisdpsq.github.io/REPOSITORY/`).

## Local preview

```
python -m http.server 8000
```

Then open http://localhost:8000. Opening `index.html` directly from disk works for everything except the PDF viewer, which needs a server.
