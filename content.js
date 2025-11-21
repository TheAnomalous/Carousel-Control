let clickedX = 0;
let clickedY = 0;

// State
let galleryImages = [];
let currentGalleryIndex = 0;
let currentImgElement = null;
let loadRequestId = 0;

// Track Mouse
document.addEventListener("contextmenu", (event) => {
  clickedX = event.clientX;
  clickedY = event.clientY;
}, true);

// Listen for Trigger
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "openModal") {
    // 1. Find the Seed (The image the user actually clicked)
    const seedData = findImageContext(clickedX, clickedY);
    
    if (seedData && seedData.src) {
        // 2. Run the Smart Engine
        if (runContextEngine(seedData)) {
            createOverlay(galleryImages[currentGalleryIndex]);
            disablePageAnimations();
        } else {
            // Fallback: Just show the single image if we can't find a gallery
            galleryImages = [normalizeUrl(seedData.src)];
            currentGalleryIndex = 0;
            createOverlay(galleryImages[0]);
            disablePageAnimations();
        }
    } else {
        alert("No image detected at this location.");
    }
  }
});

// ==========================================
// 1. LOCATOR: FIND IMAGE & CONTEXT
// ==========================================
function findImageContext(x, y) {
    const elements = document.elementsFromPoint(x, y);
    
    // Priority 1: Direct Image Tag
    for (let el of elements) {
        if (el.tagName === "IMG") {
            return { el: el, src: getBestSrc(el), type: 'img' };
        }
    }

    // Priority 2: Background Image
    for (let el of elements) {
        const bg = getBgUrl(el);
        if (bg) {
            return { el: el, src: bg, type: 'bg' };
        }
    }
    
    // Priority 3: Deep Dive (Containers)
    for (let i = 0; i < Math.min(elements.length, 5); i++) {
        const container = elements[i];
        const imgs = container.querySelectorAll('img');
        for (let img of imgs) {
            const rect = img.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && 
                x >= rect.left && x <= rect.right && 
                y >= rect.top && y <= rect.bottom) {
                return { el: img, src: getBestSrc(img), type: 'img' };
            }
        }
    }
    return null;
}

// ==========================================
// 2. THE CONTEXT ENGINE
// ==========================================
function runContextEngine(seedData) {
    const seedUrl = normalizeUrl(seedData.src);
    if (!seedUrl) return false;

    // A. Try JSON Context (Zillow/React Fix)
    // We look for a JSON array that specifically contains OUR seed image.
    const jsonResult = scanJsonForContext(seedUrl);
    if (jsonResult && jsonResult.length > 1) {
        galleryImages = jsonResult;
        alignIndex(seedUrl);
        return true;
    }

    // B. Try DOM Structural Context (Flex/GRAR Fix)
    // We look for siblings that share the same CSS classes or Parent container.
    const domResult = scanDomForContext(seedData);
    if (domResult && domResult.length > 1) {
        galleryImages = domResult;
        alignIndex(seedUrl);
        return true;
    }

    // C. Try URL Pattern Context (Fallback)
    // We look for other images that share the same filename pattern.
    const patternResult = scanPatternContext(seedUrl);
    if (patternResult && patternResult.length > 1) {
        galleryImages = patternResult;
        alignIndex(seedUrl);
        return true;
    }

    return false;
}

// --- STRATEGY A: JSON CONTEXT SCANNER ---
function scanJsonForContext(seedUrl) {
    const seedId = getBaseId(seedUrl); // e.g. "bd6fd84..." or "12345"
    const scripts = document.querySelectorAll('script[type="application/json"], script[id="__NEXT_DATA__"]');
    
    let bestList = null;
    let maxScore = -1;

    scripts.forEach(script => {
        try {
            const json = JSON.parse(script.textContent);
            
            // Recursive function to find arrays containing the seed
            const traverse = (obj) => {
                if (!obj || typeof obj !== 'object') return;

                // Is this an array?
                if (Array.isArray(obj)) {
                    // 1. Does it contain our Seed ID?
                    // We check values inside the array to see if they match the seed
                    const jsonString = JSON.stringify(obj);
                    if (jsonString.includes(seedId)) {
                        
                        // 2. Extract all URLs from this array
                        const extractedUrls = extractUrlsFromStructure(obj);
                        
                        // 3. Validate candidates
                        const validUrls = extractedUrls.filter(u => !isJunkUrl(u));
                        
                        // 4. Score this list
                        // Larger lists that contain the seed are preferred.
                        if (validUrls.length > 1) {
                            // Zillow Specific: Prefer lists with "uncropped" or "full" if multiple lists found
                            let score = validUrls.length;
                            if (jsonString.includes('uncropped')) score += 50;
                            if (jsonString.includes('original')) score += 20;
                            
                            if (score > maxScore) {
                                maxScore = score;
                                bestList = validUrls;
                            }
                        }
                    }
                }
                
                // Continue deeper
                Object.values(obj).forEach(val => traverse(val));
            };
            
            traverse(json);
        } catch (e) {}
    });

    return bestList;
}

function extractUrlsFromStructure(obj) {
    const urls = new Set();
    const str = JSON.stringify(obj);
    const urlRegex = /"(https?:\\?\/\\?\/[^"]+?\.(?:jpg|jpeg|png|webp))"/gi;
    let match;
    while ((match = urlRegex.exec(str)) !== null) {
        let u = match[1].replace(/\\/g, '');
        // Zillow High Res preference
        if (u.includes('zillowstatic')) {
             // If we have multiple sizes, the regex finds them all.
             // We will filter later in the calling function or let the Set handle it
        }
        urls.add(normalizeUrl(u));
    }
    
    // Cleanup: If we have Zillow URLs, try to filter for the best resolution
    let arr = Array.from(urls);
    if (arr.some(u => u.includes('zillowstatic'))) {
        // Keep only the largest versions if possible, or just return all unique ones
        // Zillow logic: prefer "uncropped"
        const uncropped = arr.filter(u => u.includes('uncropped'));
        if (uncropped.length > 0) return uncropped;
    }

    return arr;
}

// --- STRATEGY B: DOM STRUCTURAL SCANNER ---
function scanDomForContext(seedData) {
    const el = seedData.el;
    const seedSrc = seedData.src;
    const candidates = new Set();

    // 1. Identify "Peers" based on CSS Classes
    // If I clicked <div class="rsTmb photo">, find all other .rsTmb.photo elements
    if (el.className && typeof el.className === 'string') {
        const classes = el.className.split(' ').filter(c => c.length > 2).join('.');
        if (classes.length > 0) {
            document.querySelectorAll(`.${classes}`).forEach(peer => {
                const u = (seedData.type === 'img') ? getBestSrc(peer) : getBgUrl(peer);
                if (u) candidates.add(normalizeUrl(u));
            });
        }
    }

    // 2. Identify "Peers" based on Parent Container
    // Often images are in <li> tags inside a <ul>. Find siblings.
    if (el.parentElement) {
        const siblings = el.parentElement.parentElement.querySelectorAll(el.tagName);
        siblings.forEach(sib => {
             const u = (seedData.type === 'img') ? getBestSrc(sib) : getBgUrl(sib);
             if (u) candidates.add(normalizeUrl(u));
        });
    }

    // Filter Junk & Dedupe
    let clean = Array.from(candidates).filter(u => !isJunkUrl(u));
    
    // FlexMLS Fix: Upgrade Thumbnails
    if (clean.length > 0) {
        // Check if these look like thumbnails (contain 'thumb' or are small)
        // And check if we can pattern-match them to a high-res version found elsewhere?
        // Simplified: Just try to apply the "-o" hack if they are FlexMLS urls
        if (clean[0].includes('cdn.photos.sparkplatform.com')) {
            clean = clean.map(u => {
                if (!u.includes('-o.')) return u.replace(/(\.[\w\d]+)$/, '-o$1');
                return u;
            });
        }
    }

    return clean.length > 1 ? clean : null;
}

// --- STRATEGY C: PATTERN CLUSTER ---
function scanPatternContext(seedUrl) {
    const seedBase = getBaseId(seedUrl);
    if (seedBase.length < 4) return null;

    const allUrls = [];
    document.querySelectorAll('img').forEach(i => allUrls.push(getBestSrc(i)));
    document.querySelectorAll('*').forEach(e => {
         const bg = getBgUrl(e);
         if (bg) allUrls.push(normalizeUrl(bg));
    });

    // Filter for URLs that share the same structure as the seed
    // e.g. Same folder path
    const seedPath = seedUrl.substring(0, seedUrl.lastIndexOf('/'));
    
    const cluster = allUrls
        .filter(u => u && u.startsWith(seedPath) && !isJunkUrl(u))
        .map(u => normalizeUrl(u));

    return [...new Set(cluster)];
}

// --- UTILS ---

function getBaseId(url) {
    // returns "12345" from "image-12345-o.jpg"
    // returns "bd6fd8..." from "bd6fd8..._p_c.jpg"
    const filename = url.split('/').pop();
    return filename.split(/[-_.]/)[0]; // Split by common delimiters
}

function alignIndex(seed) {
    if (!seed) { currentGalleryIndex = 0; return; }
    const seedNorm = normalizeUrl(seed);
    const seedBase = getBaseId(seedNorm);

    // 1. Exact
    let idx = galleryImages.indexOf(seedNorm);
    
    // 2. Base ID Match (Robust)
    if (idx === -1) {
        idx = galleryImages.findIndex(u => u.includes(seedBase));
    }

    currentGalleryIndex = idx !== -1 ? idx : 0;
}

function normalizeUrl(u) {
    if (!u) return null;
    if (u.startsWith('//')) u = 'https:' + u;
    u = u.replace(/&amp;/g, '&');
    u = u.split('?')[0];
    try { return new URL(u, document.baseURI).href; } catch(e) { return u; }
}

function isJunkUrl(url) {
    if (!url) return true;
    const s = url.toLowerCase();
    if (s.includes('maps.googleapis') || s.includes('streetview') || s.includes('staticmap')) return true;
    if (s.includes('doubleclick') || s.includes('facebook.com') || s.includes('adserver')) return true;
    if (s.includes('icon') || s.includes('logo') || s.includes('avatar') || s.includes('profile') || s.includes('agent')) return true;
    if (s.includes('button') || s.includes('placeholder') || s.includes('blank') || s.includes('pixel')) return true;
    return false;
}

function getBestSrc(el) {
  if (!el) return null;
  const attrs = ['data-zoom-image', 'data-full', 'data-original', 'data-src', 'src'];
  for (let a of attrs) {
    let val = el.getAttribute(a);
    if (val && val.length > 10 && !val.startsWith('data:')) return normalizeUrl(val);
  }
  if (el.src && el.src.length > 10 && !el.src.startsWith('data:')) return normalizeUrl(el.src);
  return null;
}

function getBgUrl(el) {
  const style = window.getComputedStyle(el);
  const bg = style.backgroundImage;
  if (bg && bg !== "none" && bg.includes("url(")) {
    return bg.slice(4, -1).replace(/^["']|["']$/g, "");
  }
  return null;
}

// --- UI RENDERER ---
function disablePageAnimations() { document.body.classList.add("cz-freeze-animations"); }
function enablePageAnimations() { document.body.classList.remove("cz-freeze-animations"); }

function createOverlay(src) {
  const existing = document.getElementById("cz-overlay");
  if (existing) existing.remove();

  const overlay = document.createElement("div");
  overlay.id = "cz-overlay";
  
  const imgContainer = document.createElement("div");
  imgContainer.id = "cz-img-container";
  imgContainer.className = "cz-img-container";

  const loader = document.createElement("div");
  loader.className = "cz-loader";

  let scale = 1, pointX = 0, pointY = 0;

  const updateTransform = () => {
    imgContainer.style.transform = `translate(${pointX}px, ${pointY}px) scale(${scale})`;
  };
  
  const resetTransform = () => {
    scale = 1; pointX = 0; pointY = 0;
    updateTransform();
  };

  const loadImageIntoContainer = (url) => {
    const thisRequestId = ++loadRequestId;
    const loaderTimeout = setTimeout(() => { loader.style.display = "block"; }, 150);
    const tempImg = new Image();
    
    tempImg.onload = () => {
        if (thisRequestId !== loadRequestId) return;
        clearTimeout(loaderTimeout);
        loader.style.display = "none";

        const winW = window.innerWidth;
        const winH = window.innerHeight;
        if (tempImg.naturalWidth > (winW * 0.33) || tempImg.naturalHeight > (winH * 0.33)) {
            tempImg.style.width = "100%";
            tempImg.style.height = "100%";
            tempImg.style.objectFit = "contain";
        } else {
            tempImg.style.width = "auto";
            tempImg.style.height = "auto";
            tempImg.style.objectFit = "contain";
        }
        
        tempImg.className = "cz-fullscreen-img";
        imgContainer.innerHTML = ''; 
        imgContainer.appendChild(tempImg);
        currentImgElement = tempImg; 
        resetTransform(); 
    };
    tempImg.onerror = () => { clearTimeout(loaderTimeout); loader.style.display = "none"; };
    tempImg.src = url;
  };

  const topBtnContainer = document.createElement("div");
  topBtnContainer.className = "cz-top-btns";

  let isManualToggle = false;
  const fsBtn = document.createElement("button");
  fsBtn.innerText = "⛶";
  fsBtn.className = "cz-icon-btn";
  fsBtn.onclick = (e) => {
    e.stopPropagation();
    isManualToggle = true;
    if (!document.fullscreenElement) overlay.requestFullscreen().catch(()=>{ isManualToggle = false; });
    else document.exitFullscreen().catch(()=>{ isManualToggle = false; });
  };

  const closeBtn = document.createElement("button");
  closeBtn.innerText = "×";
  closeBtn.className = "cz-icon-btn cz-close-btn";
  
  const closeOverlay = () => {
    if (document.fullscreenElement) document.exitFullscreen().catch(()=>{});
    else {
        overlay.remove();
        enablePageAnimations();
        document.removeEventListener("keydown", keyListener);
        document.removeEventListener("fullscreenchange", fsListener);
    }
  };
  closeBtn.onclick = (e) => { e.stopPropagation(); closeOverlay(); };

  const prevBtn = document.createElement("button");
  prevBtn.innerHTML = "&#10094;";
  prevBtn.className = "cz-nav-btn cz-prev";
  const nextBtn = document.createElement("button");
  nextBtn.innerHTML = "&#10095;"; 
  nextBtn.className = "cz-nav-btn cz-next";

  if (galleryImages.length <= 1) {
    prevBtn.style.display = 'none';
    nextBtn.style.display = 'none';
  }

  const changeImage = (dir) => {
    currentGalleryIndex += dir;
    if (currentGalleryIndex < 0) currentGalleryIndex = galleryImages.length - 1;
    if (currentGalleryIndex >= galleryImages.length) currentGalleryIndex = 0;
    loadImageIntoContainer(galleryImages[currentGalleryIndex]);
  };
  
  prevBtn.onclick = (e) => { e.stopPropagation(); changeImage(-1); };
  nextBtn.onclick = (e) => { e.stopPropagation(); changeImage(1); };

  const keyListener = (e) => {
    if (e.key === "Escape") { if (!document.fullscreenElement) closeOverlay(); }
    else if (e.key === "ArrowLeft") changeImage(-1);
    else if (e.key === "ArrowRight") changeImage(1);
    else if (e.key === "f") fsBtn.click();
  };
  document.addEventListener("keydown", keyListener);

  const fsListener = () => {
      if (!document.fullscreenElement) {
          if (!isManualToggle) closeOverlay();
          isManualToggle = false;
      }
  };
  document.addEventListener("fullscreenchange", fsListener);
  setTimeout(()=> { if (!document.fullscreenElement) overlay.requestFullscreen().catch(()=>{}); }, 100);

  // Mouse
  let startX = 0, startY = 0, isDragging = false;
  overlay.addEventListener("wheel", (e) => {
    e.preventDefault();
    const delta = -e.deltaY;
    const factor = 1.1;
    const oldScale = scale;
    if (delta > 0) scale *= factor; else scale /= factor;
    if (scale < 0.5) scale = 0.5;
    const cx = window.innerWidth / 2;
    const cy = window.innerHeight / 2;
    const mx = e.clientX - cx;
    const my = e.clientY - cy;
    pointX -= (mx - pointX) * (scale / oldScale - 1);
    pointY -= (my - pointY) * (scale / oldScale - 1);
    updateTransform();
  }, { passive: false });

  overlay.addEventListener("mousedown", (e) => {
    if (e.target.tagName === "BUTTON") return;
    e.preventDefault();
    isDragging = true;
    startX = e.clientX;
    startY = e.clientY;
    if (currentImgElement) currentImgElement.style.cursor = "grabbing";
  });

  window.addEventListener("mousemove", (e) => {
    if (!isDragging) return;
    e.preventDefault();
    pointX += e.clientX - startX;
    pointY += e.clientY - startY;
    startX = e.clientX;
    startY = e.clientY;
    updateTransform();
  });

  window.addEventListener("mouseup", () => {
    isDragging = false;
    if (currentImgElement) currentImgElement.style.cursor = "grab";
  });

  overlay.addEventListener("dblclick", (e) => {
    if (e.target.tagName === "BUTTON") return;
    e.preventDefault();
    resetTransform();
  });

  topBtnContainer.appendChild(fsBtn);
  topBtnContainer.appendChild(closeBtn);
  overlay.appendChild(imgContainer);
  overlay.appendChild(loader);
  overlay.appendChild(topBtnContainer);
  overlay.appendChild(prevBtn);
  overlay.appendChild(nextBtn);
  document.body.appendChild(overlay);

  loadImageIntoContainer(src);
}