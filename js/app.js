/**
 * Cellcom Academy - "Responding to a Frustrated Customer" (Group 9)
 * Main Application Logic (js/app.js)
 *
 * Modules:
 * 0. SCORM 1.2 LMS Integration, Text-Size Persistence, Glossary Drawer & ScrollSpy
 * 1. Accessible Flip Cards Controller
 * 2. Recorded Call Analyzer & Audio Player
 * 3. Interactive Service Chat Simulator & Frustration Level Meter (2 Closed Cases)
 * 4. Assessment Form Validator, 5-State Pedagogical Evaluator & Core Rule Gate
 */

'use strict';

/* ==========================================================================
   SCORM 1.2 Integration - Milestone 1:
   Connection, Learner Personalization & Offline/Review Mode Handling
   ========================================================================== */

const DEFAULT_LEARNER_NAME = 'לומד/ת';
let isScormConnected = false;
let isScormTerminated = false;
let isReadOnlyLessonMode = false;
let initialLessonStatus = '';
const sessionStartTime = Date.now();
let interactionsBatch = [];
let want_to_save = false;
const PASSING_SCORE = 75;

/**
 * Formats elapsed milliseconds into SCORM 1.2 session_time (HH:MM:SS) and a human-readable Hebrew string.
 * @param {number} elapsedMs
 * @returns {{ scormTime: string, displayTime: string }}
 */
function formatSessionDuration(elapsedMs) {
  const totalSeconds = Math.max(1, Math.floor(elapsedMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const hh = String(hours).padStart(2, '0');
  const mm = String(minutes).padStart(2, '0');
  const ss = String(seconds).padStart(2, '0');

  return {
    scormTime: `${hh}:${mm}:${ss}`,
    displayTime: hours > 0 ? `${hh}:${mm}:${ss} שעות` : `${mm}:${ss} דקות`
  };
}

/**
 * Calculates the final score (0-100) from interactionsBatch.
 * 5 scored questions, 20 points each:
 * Single-choice questions (Q1A, Q1B, Q4 Core Rule) earn 0 or 20 points;
 * Question 2 (multi-choice) and Question 3 (open-ended) each divide their 20 points by 3 components ([0, 7, 13, 20]).
 * @param {Array<Object>} interactions
 * @returns {number}
 */
function calculateFinalScore(interactions) {
  if (!Array.isArray(interactions) || interactions.length === 0) return 0;
  const totalRaw = interactions.reduce((sum, item) => {
    if (typeof item.earnedPoints === 'number') {
      return sum + item.earnedPoints;
    }
    const weight = Number(item.weighting) || 20;
    return item.result === 'correct' ? sum + weight : sum;
  }, 0);
  return Math.min(100, Math.max(0, Math.round(totalRaw)));
}

/**
 * Sends final score (0-100), lesson_status ('passed' / 'failed'), session_time,
 * an explicit status/core-rule reason in cmi.comments, and a JSON snapshot of the submitted answers
 * in cmi.suspend_data (for review mode restoration) to the SCORM 1.2 LMS, commits, and terminates.
 * @param {number} finalScore
 * @param {string} lessonStatus
 * @param {string} scormSessionTime
 * @param {Object} submittedFormState
 * @param {string} [scormComment='']
 * @returns {boolean} True if saved to LMS, false if offline or read-only mode.
 */
function finalizeScormSubmission(
  finalScore,
  lessonStatus,
  scormSessionTime,
  submittedFormState,
  scormComment = ''
) {
  if (!isScormConnected || isReadOnlyLessonMode || typeof pipwerks === 'undefined' || !pipwerks.SCORM) {
    return false;
  }

  try {
    pipwerks.SCORM.set('cmi.core.score.min', '0');
    pipwerks.SCORM.set('cmi.core.score.max', '100');
    pipwerks.SCORM.set('cmi.core.score.raw', String(finalScore));
    pipwerks.SCORM.set('cmi.core.lesson_status', lessonStatus);
    pipwerks.SCORM.set('cmi.core.session_time', scormSessionTime);

    if (scormComment) {
      pipwerks.SCORM.set('cmi.comments', String(scormComment).slice(0, 4000));
    }

    if (submittedFormState) {
      const serializedState = JSON.stringify(submittedFormState);
      if (serializedState.length <= 4000) {
        pipwerks.SCORM.set('cmi.suspend_data', serializedState);
      }
    }

    pipwerks.SCORM.save();
    terminateScormConnection();

    // Refresh the background Moodle opener page so the updated attempt score appears immediately when closing the popup
    setTimeout(() => {
      try {
        const openerWin = (window.top && window.top.opener) || window.opener;
        if (openerWin && !openerWin.closed && openerWin.location) {
          openerWin.location.reload();
        }
      } catch (e) {
        // Cross-origin frame access ignored safely
      }
    }, 450);

    return true;
  } catch (err) {
    console.warn('[SCORM] Error while finalizing LMS submission:', err);
    return false;
  }
}

/**
 * Locks the assessment form after a successful submission so the user cannot double-submit or reset the form.
 */
function lockAssessmentFormAfterSubmission() {
  const form = document.getElementById('assessment-form');
  const submitBtn = document.getElementById('submit-assessment-btn');
  const resetBtn = document.getElementById('reset-assessment-btn');

  if (submitBtn) {
    submitBtn.disabled = true;
    submitBtn.setAttribute('aria-disabled', 'true');
    submitBtn.textContent = '✔ ההגשה הושלמה';
  }

  if (resetBtn) {
    resetBtn.disabled = true;
    resetBtn.setAttribute('aria-disabled', 'true');
    resetBtn.classList.add('d-none');
  }

  if (form) {
    const controls = form.querySelectorAll('input, select, textarea, #q1b-custom-trigger');
    controls.forEach((ctrl) => {
      ctrl.disabled = true;
    });

    const optionCards = form.querySelectorAll('.custom-option-check');
    optionCards.forEach((card) => {
      card.removeAttribute('tabindex');
      card.style.pointerEvents = 'none';
    });
  }
}

/**
 * Returns the current wall-clock time formatted as HH:MM:SS for SCORM 1.2 cmi.interactions.n.time.
 * @returns {string}
 */
function getCurrentScormTime() {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  const ss = String(now.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

/**
 * Sends the collected interactionsBatch array to the SCORM 1.2 LMS (Milestone 2).
 * Safely skips LMS writes when offline or in review/preview mode.
 * @param {Array<Object>} interactions
 * @returns {boolean} True if interactions were sent to the LMS, false otherwise.
 */
function sendInteractionsToLMS(interactions) {
  if (!Array.isArray(interactions) || interactions.length === 0) {
    return false;
  }

  if (!isScormConnected || isReadOnlyLessonMode || typeof pipwerks === 'undefined' || !pipwerks.SCORM) {
    return false;
  }

  try {
    const rawCount = getScormValue('cmi.interactions._count');
    let baseIndex = parseInt(rawCount, 10);
    if (!Number.isFinite(baseIndex) || baseIndex < 0) {
      baseIndex = 0;
    }

    interactions.forEach((item, offset) => {
      const idx = baseIndex + offset;
      const prefix = `cmi.interactions.${idx}`;

      pipwerks.SCORM.set(`${prefix}.id`, String(item.id || ''));
      pipwerks.SCORM.set(`${prefix}.type`, String(item.type || 'choice'));
      if (item.time) {
        pipwerks.SCORM.set(`${prefix}.time`, String(item.time));
      }
      if (item.weighting !== undefined) {
        pipwerks.SCORM.set(`${prefix}.weighting`, String(item.weighting));
      }
      if (Array.isArray(item.correct_responses) && item.correct_responses.length > 0) {
        pipwerks.SCORM.set(
          `${prefix}.correct_responses.0.pattern`,
          String(item.correct_responses[0]).slice(0, 255)
        );
      }
      pipwerks.SCORM.set(
        `${prefix}.student_response`,
        String(item.student_response ?? '').slice(0, 255)
      );
      pipwerks.SCORM.set(`${prefix}.result`, String(item.result || 'neutral'));
    });

    pipwerks.SCORM.save();
    return true;
  } catch (err) {
    console.warn('[SCORM] Error while sending interactions to LMS:', err);
    return false;
  }
}

/**
 * Initializes the SCORM 1.2 connection safely using pipwerks wrapper.
 * Disables automatic status/exit saving so mid-session exits do not persist partial data.
 * @returns {boolean} True if connected to an LMS, false otherwise.
 */
function initScormConnection() {
  if (typeof pipwerks === 'undefined' || !pipwerks.SCORM) {
    isScormConnected = false;
    return false;
  }

  try {
    pipwerks.SCORM.version = '1.2';
    pipwerks.SCORM.handleExitMode = false;
    pipwerks.SCORM.handleCompletionStatus = false;
    isScormConnected = Boolean(pipwerks.SCORM.init());
  } catch (err) {
    console.warn('[SCORM] Failed to initialize LMS connection:', err);
    isScormConnected = false;
  }

  return isScormConnected;
}

/**
 * Safely reads a SCORM 1.2 CMI parameter; returns empty string when offline or unavailable.
 * @param {string} parameter - SCORM 1.2 data model element (e.g., 'cmi.core.student_name')
 * @returns {string}
 */
function getScormValue(parameter) {
  if (!isScormConnected || typeof pipwerks === 'undefined' || !pipwerks.SCORM) {
    return '';
  }

  try {
    const value = pipwerks.SCORM.get(parameter);
    if (value === null || value === undefined) return '';
    const normalized = String(value).trim();
    if (!normalized || normalized === 'null' || normalized === 'undefined') {
      return '';
    }
    return normalized;
  } catch (err) {
    console.warn(`[SCORM] Failed to read "${parameter}":`, err);
    return '';
  }
}

/**
 * Parses Moodle's "Last, First" student_name format and returns the first name (or fallback).
 * @param {string} rawName
 * @returns {string}
 */
function formatLearnerFirstName(rawName) {
  if (!rawName || typeof rawName !== 'string') {
    return DEFAULT_LEARNER_NAME;
  }

  const trimmed = rawName.trim();
  if (!trimmed) {
    return DEFAULT_LEARNER_NAME;
  }

  if (trimmed.includes(',')) {
    const parts = trimmed.split(',');
    const firstName = (parts[1] || '').trim();
    if (firstName) return firstName;
    const lastNameFallback = (parts[0] || '').trim();
    return lastNameFallback || DEFAULT_LEARNER_NAME;
  }

  return trimmed.split(/\s+/)[0] || DEFAULT_LEARNER_NAME;
}

/**
 * Formats Moodle's "Last, First" student_name into "First Last" (up to 25 letters)
 * for pre-filling the representative name input in the assessment form.
 * @param {string} rawName
 * @returns {string}
 */
function formatLearnerFullName(rawName) {
  if (!rawName || typeof rawName !== 'string') return '';
  const trimmed = rawName.trim();
  if (!trimmed) return '';

  let fullName = trimmed;
  if (trimmed.includes(',')) {
    const parts = trimmed.split(',');
    const lastName = (parts[0] || '').trim();
    const firstName = (parts[1] || '').trim();
    fullName = [firstName, lastName].filter(Boolean).join(' ');
  }

  // Keep only letters, spaces, hyphens and apostrophes, up to 25 characters
  const cleaned = fullName.replace(/[^A-Za-z\u0590-\u05FF\s'-]/g, '').trim();
  return cleaned.slice(0, 25).trim();
}

/**
 * Renders the learner's first name in #learner-name in the Hero heading,
 * and pre-fills #rep-name-input if a valid LMS student name exists.
 */
function renderLearnerName() {
  const nameContainer = document.getElementById('learner-name');
  const rawName = isScormConnected ? getScormValue('cmi.core.student_name') : '';
  const firstName = formatLearnerFirstName(rawName);

  if (nameContainer) {
    nameContainer.textContent = firstName;
  }

  // Pre-fill the representative name input in the form when LMS provides a learner name
  if (rawName) {
    const repNameInput = document.getElementById('rep-name-input');
    const repNameCharBadge = document.getElementById('rep-name-char-badge');
    const fullName = formatLearnerFullName(rawName);

    if (repNameInput && fullName.length >= 2) {
      repNameInput.value = fullName;
      if (repNameCharBadge) {
        repNameCharBadge.textContent = `${fullName.length} / 25 תווים`;
        repNameCharBadge.className = 'badge bg-success-subtle text-success-emphasis border';
      }
    }
  }
}

/**
 * Displays a notice banner at the top of #main-content when running outside the LMS
 * or when opened in review/preview lesson_mode.
 * @param {string} messageText
 */
function renderLmsNoticeBanner(messageText) {
  let alertEl = document.getElementById('offline-lms-alert');
  if (!alertEl) {
    const mainEl = document.getElementById('main-content');
    if (!mainEl) return;

    const wrapper = document.createElement('div');
    wrapper.id = 'offline-lms-banner';
    wrapper.className = 'container pt-3';

    alertEl = document.createElement('div');
    alertEl.id = 'offline-lms-alert';
    alertEl.className = 'alert alert-warning mb-0 fw-semibold small shadow-sm';
    alertEl.setAttribute('role', 'status');

    wrapper.appendChild(alertEl);
    mainEl.prepend(wrapper);
  }

  alertEl.textContent = messageText;
}

/**
 * Cleanly terminates the SCORM session on window unload without saving mid-session data.
 */
function terminateScormConnection() {
  if (!isScormConnected || isScormTerminated) return;
  isScormTerminated = true;

  try {
    if (typeof pipwerks !== 'undefined' && pipwerks.SCORM) {
      pipwerks.SCORM.set('cmi.core.exit', '');
      pipwerks.SCORM.quit();
    }
  } catch (err) {
    console.warn('[SCORM] Error while terminating LMS connection:', err);
  } finally {
    isScormConnected = false;
  }
}

/**
 * Entry point for Milestone 1: connects to LMS, personalizes learner name,
 * checks lesson_mode / initial lesson_status, and handles offline banner.
 */
function initLearningSession() {
  const connected = initScormConnection();
  renderLearnerName();

  if (connected) {
    initialLessonStatus = getScormValue('cmi.core.lesson_status').toLowerCase();
    const lessonMode = getScormValue('cmi.core.lesson_mode').toLowerCase();
    const creditMode = getScormValue('cmi.core.credit').toLowerCase();

    // Check if the window/parent URL in Moodle contains mode=preview or mode=browse
    let isUrlPreview = false;
    try {
      const searchStr = `${window.location.search} ${window.parent && window.parent !== window ? window.parent.location.search : ''
        }`.toLowerCase();
      if (searchStr.includes('mode=preview') || searchStr.includes('mode=browse') || searchStr.includes('mode=review')) {
        isUrlPreview = true;
      }
    } catch (e) {
      // Cross-origin frame access ignored safely
    }

    if (
      isUrlPreview ||
      lessonMode === 'review' ||
      lessonMode === 'preview' ||
      lessonMode === 'browse' ||
      creditMode === 'no-credit' ||
      initialLessonStatus === 'browsed'
    ) {
      isReadOnlyLessonMode = true;
      renderLmsNoticeBanner(
        'מצב צפייה / תצוגה מקדימה: ניתן לעיין ביחידה ולתרגל, אך התשובות והציון לא יישמרו.'
      );
    } else if (initialLessonStatus === 'not attempted' || !initialLessonStatus) {
      // Mark active normal attempt as 'incomplete' so closing mid-session does not lock the attempt into 'review' mode
      try {
        pipwerks.SCORM.set('cmi.core.lesson_status', 'incomplete');
        pipwerks.SCORM.save();
      } catch (err) {
        console.warn('[SCORM] Failed to set initial incomplete status:', err);
      }
    }

    window.addEventListener('beforeunload', terminateScormConnection);
    window.addEventListener('pagehide', terminateScormConnection);
  } else {
    renderLmsNoticeBanner(
      'היחידה פועלת מחוץ למערכת הקורס: אפשר לתרגל, אבל התשובות והציון לא יישמרו.'
    );
  }
}

document.addEventListener('DOMContentLoaded', () => {
  initTextSizeControls();
  initGlossaryDrawer();
  initLearningSession();
  initNavbarScrollSpy();
  initFlipCards();
  initTranscriptAnalyzer();
  initChatFrustrationSimulator();
  initAssessmentForm();
});

/* ==========================================================================
   0A. Persistent Accessible Text-Size Controller (localStorage)
   ========================================================================== */

function initTextSizeControls() {
  const STORAGE_KEY = 'cellcom_unit_text_scale';
  const SCALE_LEVELS = [
    { key: '100', percent: 100, className: '', label: 'גודל טקסט רגיל (100%)' },
    { key: '125', percent: 125, className: 'text-scale-125', label: 'גודל טקסט מוגדל (125%)' },
    { key: '150', percent: 150, className: 'text-scale-150', label: 'גודל טקסט מוגדל (150%)' },
    { key: '175', percent: 175, className: 'text-scale-175', label: 'גודל טקסט מוגדל מאוד (175%)' },
    { key: '200', percent: 200, className: 'text-scale-200', label: 'גודל טקסט מקסימלי (200%)' }
  ];

  const decreaseBtn = document.getElementById('font-decrease-btn');
  const resetBtn = document.getElementById('font-reset-btn');
  const increaseBtn = document.getElementById('font-increase-btn');
  const liveStatus = document.getElementById('font-size-live');

  let currentIndex = 0; // Default: 100%

  function readSavedScaleIndex() {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY) || '100';
      if (saved === 'lg') return 1;
      const idx = SCALE_LEVELS.findIndex((lvl) => lvl.key === saved);
      return idx >= 0 ? idx : 0;
    } catch (err) {
      return 0;
    }
  }

  function saveScaleKey(scaleKey) {
    try {
      window.localStorage.setItem(STORAGE_KEY, scaleKey);
    } catch (err) {
      // Storage blocked in private/sandboxed mode; continue in-memory safely
    }
  }

  function applyScaleByIndex(index, announce = false) {
    const clampedIndex = Math.min(SCALE_LEVELS.length - 1, Math.max(0, index));
    currentIndex = clampedIndex;
    const activeLevel = SCALE_LEVELS[clampedIndex];
    const htmlEl = document.documentElement;

    SCALE_LEVELS.forEach((lvl) => {
      if (lvl.className) {
        htmlEl.classList.remove(lvl.className);
      }
    });

    if (activeLevel.className) {
      htmlEl.classList.add(activeLevel.className);
    }

    saveScaleKey(activeLevel.key);

    if (decreaseBtn) {
      decreaseBtn.disabled = clampedIndex === 0;
    }
    if (increaseBtn) {
      increaseBtn.disabled = clampedIndex === SCALE_LEVELS.length - 1;
    }
    if (resetBtn) {
      const isNormal = clampedIndex === 0;
      resetBtn.textContent = `${activeLevel.percent}%`;
      resetBtn.classList.toggle('active', isNormal);
      resetBtn.setAttribute('aria-pressed', String(isNormal));
      resetBtn.setAttribute(
        'title',
        isNormal ? 'גודל טקסט רגיל (100%)' : `גודל נוכחי ${activeLevel.percent}% – לחצו לאיפוס ל-100%`
      );
    }
    if (announce && liveStatus) {
      liveStatus.textContent = activeLevel.label;
    }
  }

  // Restore saved preference immediately on load
  applyScaleByIndex(readSavedScaleIndex(), false);

  if (decreaseBtn) {
    decreaseBtn.addEventListener('click', () => applyScaleByIndex(currentIndex - 1, true));
  }
  if (resetBtn) {
    resetBtn.addEventListener('click', () => applyScaleByIndex(0, true));
  }
  if (increaseBtn) {
    increaseBtn.addEventListener('click', () => applyScaleByIndex(currentIndex + 1, true));
  }
}

/* ==========================================================================
   0B. Interactive Concept Glossary Drawer Controller
   ========================================================================== */

function initGlossaryDrawer() {
  const drawerEl = document.getElementById('glossaryOffcanvas');
  if (!drawerEl) return;

  const openNavbarBtn = document.getElementById('open-glossary-btn');
  const termButtons = Array.from(document.querySelectorAll('[data-glossary-term]'));
  const glossaryCards = Array.from(drawerEl.querySelectorAll('[data-glossary-card]'));
  let pendingHighlightTerm = null;
  let lastGlossaryTriggerEl = null;

  function clearCardHighlights() {
    glossaryCards.forEach((card) => card.classList.remove('is-highlighted'));
  }

  function focusAndHighlightTerm(termKey) {
    clearCardHighlights();
    if (!termKey) return;
    const targetCard = document.getElementById(`glossary-card-${termKey}`);
    if (targetCard) {
      targetCard.classList.add('is-highlighted');
      targetCard.scrollIntoView({ behavior: 'smooth', block: 'center' });
      targetCard.focus({ preventScroll: true });
    }
  }

  drawerEl.addEventListener('shown.bs.offcanvas', () => {
    if (pendingHighlightTerm) {
      focusAndHighlightTerm(pendingHighlightTerm);
      pendingHighlightTerm = null;
    }
  });

  // WCAG 2.4.3: Return keyboard focus directly to the exact button that opened the glossary
  drawerEl.addEventListener('hidden.bs.offcanvas', () => {
    if (lastGlossaryTriggerEl && typeof lastGlossaryTriggerEl.focus === 'function') {
      const triggerToRestore = lastGlossaryTriggerEl;
      lastGlossaryTriggerEl = null;
      window.requestAnimationFrame(() => {
        triggerToRestore.focus({ preventScroll: true });
      });
    }
  });

  if (openNavbarBtn) {
    openNavbarBtn.addEventListener('click', () => {
      lastGlossaryTriggerEl = openNavbarBtn;
      pendingHighlightTerm = null;
      clearCardHighlights();
    });
  }

  termButtons.forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const termKey = btn.getAttribute('data-glossary-term');
      if (!termKey) return;

      lastGlossaryTriggerEl = btn;

      if (typeof bootstrap !== 'undefined' && bootstrap.Offcanvas) {
        const drawerInstance = bootstrap.Offcanvas.getOrCreateInstance(drawerEl);
        if (drawerEl.classList.contains('show')) {
          focusAndHighlightTerm(termKey);
        } else {
          pendingHighlightTerm = termKey;
          drawerInstance.show(btn);
        }
      }
    });
  });
}

/* ==========================================================================
   0. Top Navbar ScrollSpy Controller (Dynamic Pink Highlight Box on Scroll)
   ========================================================================== */

function initNavbarScrollSpy() {
  const navLinks = Array.from(
    document.querySelectorAll('.navbar-nav .nav-link[href^="#"]')
  );
  if (navLinks.length === 0) return;

  const trackedSections = navLinks
    .map((link) => {
      const targetId = link.getAttribute('href').slice(1);
      const sectionEl = document.getElementById(targetId);
      return sectionEl ? { link, sectionEl } : null;
    })
    .filter(Boolean);

  if (trackedSections.length === 0) return;

  function setActiveLink(activeLink) {
    navLinks.forEach((link) => {
      const isActive = link === activeLink;
      link.classList.toggle('active', isActive);
      if (isActive) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    });
  }

  function updateActiveSectionOnScroll() {
    const scrollPosition = window.scrollY + 170;
    const isNearPageBottom =
      window.innerHeight + window.scrollY >=
      document.documentElement.scrollHeight - 60;

    if (isNearPageBottom) {
      setActiveLink(trackedSections[trackedSections.length - 1].link);
      return;
    }

    let currentMatch = trackedSections[0].link;
    for (let i = 0; i < trackedSections.length; i += 1) {
      const { link, sectionEl } = trackedSections[i];
      if (sectionEl.offsetTop <= scrollPosition) {
        currentMatch = link;
      }
    }

    setActiveLink(currentMatch);
  }

  let isTicking = false;
  window.addEventListener(
    'scroll',
    () => {
      if (!isTicking) {
        window.requestAnimationFrame(() => {
          updateActiveSectionOnScroll();
          isTicking = false;
        });
        isTicking = true;
      }
    },
    { passive: true }
  );

  window.addEventListener('resize', updateActiveSectionOnScroll, { passive: true });
  updateActiveSectionOnScroll();
}

/* ==========================================================================
   1. Accessible Flip Cards Controller (Segment 2)
   ========================================================================== */

function initFlipCards() {
  const flipButtons = document.querySelectorAll('.flip-card-trigger');

  flipButtons.forEach((button) => {
    button.addEventListener('click', () => {
      const isCurrentlyFlipped = button.classList.toggle('is-flipped');
      button.setAttribute('aria-pressed', String(isCurrentlyFlipped));
    });
  });
}

/* ==========================================================================
   2. Recorded Call Analyzer & Audio Player (Segment 3)
   ========================================================================== */

function initTranscriptAnalyzer() {
  const filterButtons = document.querySelectorAll('.transcript-filter-btn');
  const transcriptSegments = document.querySelectorAll('.transcript-segment');
  const audioPlayBtn = document.getElementById('simulate-audio-btn');
  const audioBtnIcon = document.getElementById('audio-btn-icon');
  const audioBtnText = document.getElementById('audio-btn-text');
  const audioStatusLive = document.getElementById('audio-status-live');

  let playbackInterval = null;
  let isPlaying = false;

  filterButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetHighlight = btn.getAttribute('data-highlight');

      filterButtons.forEach((otherBtn) => {
        const isMatch = otherBtn === btn;
        otherBtn.classList.toggle('active', isMatch);
        otherBtn.setAttribute('aria-pressed', String(isMatch));
      });

      transcriptSegments.forEach((segment) => {
        const segmentType = segment.getAttribute('data-segment');
        if (targetHighlight === 'all' || segmentType === targetHighlight) {
          segment.classList.remove('dimmed');
          segment.classList.toggle('highlighted-focus', targetHighlight !== 'all');
        } else {
          segment.classList.add('dimmed');
          segment.classList.remove('highlighted-focus');
        }
      });
    });
  });

  if (!audioPlayBtn) return;

  const timelineSteps = [
    {
      elementId: 'transcript-line-1',
      audioSrc: 'assets/turn1.mp3',
      spokenText:
        'היי, רציתי להתייעץ לגבי החבילה שלי בסלולר. כל חודש חבילת הגלישה נגמרת לי מהר מדי באמצע החודש, ואני לא יודעת אם שווה לי לשדרג ולאיזו חבילה כדאי.',
      pitch: 1.15,
      statusText: 'מנגן כעת (00:00-00:12): מיכל מתארת את הקושי – חבילת הגלישה נגמרת לה מהר מדי באמצע החודש.'
    },
    {
      elementId: 'transcript-line-2',
      audioSrc: 'assets/turn2.mp3',
      spokenText:
        'היי מיכל, בשמחה נבדוק יחד מה הכי משתלם עבורך. אני רואה שכרגע את בחבילה של שמונים ג\'יגה – באיזה שלב של החודש את מקבלת הודעה שהחבילה מסתיימת, והאם יש שימוש מיוחד כמו שיתוף נקודה חמה למחשב?',
      pitch: 0.92,
      statusText: 'מנגן כעת (00:13-00:26): הנציג אלון מגיב בגישה מכבדת, מתייחס לעובדת ה-80GB ומברר בענייניות את אופי השימוש.'
    },
    {
      elementId: 'transcript-line-3',
      audioSrc: 'assets/turn3.mp3',
      spokenText:
        'כן! התחלתי ללמוד באוניברסיטה פעמיים בשבוע ואני מחברת את הלפטופ לנקודה חמה מהטלפון, ואז כבר סביב העשרים בחודש נגמרת לי החבילה.',
      pitch: 1.15,
      statusText: 'מנגן כעת (00:27-00:39): מיכל משתפת את העובדות – חיבור המחשב לנקודה חמה בלימודים וסיום החבילה ב-20 לחודש.'
    },
    {
      elementId: 'transcript-line-4',
      audioSrc: 'assets/turn4.mp3',
      spokenText:
        'עכשיו התמונה ברורה לגמרי: בגלל החיבור של הלפטופ לנקודה חמה בלימודים פעמיים בשבוע, נפח השמונים ג\'יגה מסתיים לך עשרה ימים לפני סוף החודש, ואת מחפשת שדרוג מתאים שיכסה את הגלישה בלימודים בלי לקפוץ למחיר מיותר – הבנתי נכון?',
      pitch: 0.92,
      statusText: 'מנגן כעת (00:40-00:55): הנציג משקף בענייניות את כל העובדות ומגדיר צעד המשך ברור ללא הבטחות שווא.'
    }
  ];

  let activeAudioElement = null;
  const singleTurnButtons = document.querySelectorAll('.play-single-turn-btn');

  function stopSimulatedPlayback(completedNaturally = false) {
    if (playbackInterval) {
      clearTimeout(playbackInterval);
      playbackInterval = null;
    }
    if (activeAudioElement) {
      activeAudioElement.pause();
      activeAudioElement.currentTime = 0;
      activeAudioElement = null;
    }
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    isPlaying = false;
    audioPlayBtn.setAttribute('aria-pressed', 'false');
    audioBtnIcon.textContent = '▶';
    audioBtnText.textContent = 'השמע הקלטת שיחה מלאה';

    timelineSteps.forEach((step) => {
      const el = document.getElementById(step.elementId);
      if (el) el.classList.remove('active-reading');
    });

    singleTurnButtons.forEach((btn) => {
      btn.textContent = '🔊 השמע משפט';
    });

    audioStatusLive.textContent = completedNaturally
      ? 'השמעת השיחה הסתיימה: הלקוחה נענתה בכבוד וצעד ההמשך הוגדר בבירור.'
      : 'מצב נגן: ההשמעה הופסקה.';
  }

  function playStepAtIndex(stepIdx, playSequence = true) {
    if (!isPlaying) return;
    if (stepIdx >= timelineSteps.length) {
      stopSimulatedPlayback(true);
      return;
    }

    const currentStep = timelineSteps[stepIdx];
    timelineSteps.forEach((step, idx) => {
      const el = document.getElementById(step.elementId);
      if (el) {
        el.classList.toggle('active-reading', idx === stepIdx);
      }
    });

    singleTurnButtons.forEach((btn, idx) => {
      btn.textContent = idx === stepIdx ? '⏹ מנגן...' : '🔊 השמע משפט';
    });

    audioStatusLive.textContent = currentStep.statusText;

    const testAudio = new Audio(currentStep.audioSrc);
    activeAudioElement = testAudio;

    testAudio.addEventListener('ended', () => {
      if (!isPlaying) return;
      if (playSequence) {
        playbackInterval = setTimeout(() => playStepAtIndex(stepIdx + 1, true), 350);
      } else {
        stopSimulatedPlayback(true);
      }
    });

    testAudio.addEventListener('error', () => {
      activeAudioElement = null;
      if ('speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const utterance = new SpeechSynthesisUtterance(currentStep.spokenText);
        utterance.lang = 'he-IL';
        utterance.rate = 1.02;
        utterance.pitch = currentStep.pitch || 1;
        utterance.onend = () => {
          if (isPlaying) {
            if (playSequence) {
              playStepAtIndex(stepIdx + 1, true);
            } else {
              stopSimulatedPlayback(true);
            }
          }
        };
        window.speechSynthesis.speak(utterance);
      } else {
        playbackInterval = setTimeout(() => {
          if (playSequence) {
            playStepAtIndex(stepIdx + 1, true);
          } else {
            stopSimulatedPlayback(true);
          }
        }, 3500);
      }
    });

    testAudio.play().catch(() => {
      testAudio.dispatchEvent(new Event('error'));
    });
  }

  audioPlayBtn.addEventListener('click', () => {
    if (isPlaying) {
      stopSimulatedPlayback(false);
      return;
    }

    isPlaying = true;
    audioPlayBtn.setAttribute('aria-pressed', 'true');
    audioBtnIcon.textContent = '⏹';
    audioBtnText.textContent = 'עצור השמעה';

    playStepAtIndex(0, true);
  });

  singleTurnButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      const targetIdx = Number(btn.getAttribute('data-turn-index'));
      if (isPlaying && btn.textContent.includes('מנגן')) {
        stopSimulatedPlayback(false);
        return;
      }
      stopSimulatedPlayback(false);
      isPlaying = true;
      audioPlayBtn.setAttribute('aria-pressed', 'true');
      audioBtnIcon.textContent = '⏹';
      audioBtnText.textContent = 'עצור השמעה';
      playStepAtIndex(targetIdx, false);
    });
  });
}

/* ==========================================================================
   3. Interactive Service Chat Simulator & Playful Frustration Meter (Segment 4)
   ========================================================================== */

/**
 * Builds a playful yet sleek circular SVG gauge showing both the Frustration Percentage ring
 * and an expressive mood face icon so the representative sees how they lower the customer's frustration.
 * @param {number} frustrationPercent - 10 to 100
 * @param {string} strokeColor - Hex color string
 * @param {string} moodEmoji - Expressive face emoji ('😤', '🤨', '😊')
 * @returns {string} SVG markup string
 */
function buildFrustrationGaugeSvg(frustrationPercent, strokeColor, textColor, moodEmoji) {
  const radius = 27;
  const circumference = 2 * Math.PI * radius;
  const offset = circumference - (frustrationPercent / 100) * circumference;
  return `
    <svg viewBox="0 0 70 70" width="68" height="68" role="img" aria-hidden="true">
      <circle cx="35" cy="35" r="${radius}" fill="#FFFFFF" stroke="#E2E8F0" stroke-width="6"/>
      <circle
        cx="35"
        cy="35"
        r="${radius}"
        fill="none"
        stroke="${strokeColor}"
        stroke-width="6"
        stroke-linecap="round"
        stroke-dasharray="${circumference.toFixed(1)}"
        stroke-dashoffset="${offset.toFixed(1)}"
        transform="rotate(-90 35 35)"/>
      <text x="35" y="33" text-anchor="middle" font-size="18">${moodEmoji}</text>
      <text x="35" y="49" text-anchor="middle" font-family="Rubik, Heebo, sans-serif" font-size="11" font-weight="800" fill="${textColor}">${frustrationPercent}%</text>
    </svg>`;
}

/**
 * Visual & Accessible metadata for the Frustration Level Meter states.
 * Notice that frustration DROPS from 95%-100% (boil/high) -> 45% (calming) -> 10% (calm & cooperative).
 */
const FRUSTRATION_STATES = {
  boiling: {
    cssClass: 'state-foggy',
    strokeColor: '#DC2626',
    textColor: '#7F1D1D',
    emoji: '😤',
    titlePrefix: 'תסכול גבוה!',
    description: 'הכירו בקושי באמפתיה והימנעו מהאשמה או הבטחת שווא.'
  },
  calming: {
    cssClass: 'state-clearing',
    strokeColor: '#D97706',
    textColor: '#78350F',
    emoji: '🤨',
    titlePrefix: 'התסכול יורד',
    description: 'הלקוח מקשיב. כעת התייחסו בענייניות לעובדות.'
  },
  calm: {
    cssClass: 'state-sharp',
    strokeColor: '#15803D',
    textColor: '#14532D',
    emoji: '😊',
    titlePrefix: 'רגוע ומשתף פעולה!',
    description: 'שילבתם הכרה בקושי, עובדות וצעד המשך ברור.'
  }
};

/**
 * Two distinct, non-repetitive closed chat simulation cases for the Simulator:
 * Case 1: Lior (Frustrated about an unfamiliar 29 NIS repair service charge on his son's line)
 * Case 2: Noa (Frustrated that activating an eSIM on her new device got stuck and left her without service for two hours)
 */
const CHAT_CASES = {
  billing_inquiry: {
    caseId: 'billing_inquiry',
    customerName: 'ליאור כהן • לקוח סלקום',
    customerAvatar: 'לכ',
    customerSub: 'מנוי סלולר • חיוב שירות תיקונים (29 ש"ח)',
    initialClue: 'פתיחה: חיוב 29 ש"ח על שירות תיקונים',
    turns: [
      {
        turnNumber: 1,
        promptLegend: 'שלב 1 מתוך 3 (הכרה בקושי): בחרו תגובת פתיחה שמורידה תסכול:',
        customerOpeningMessage:
          'ממש מרגיז לגלות בחשבונית שאתם מחייבים אותי ב-29 ש"ח על "שירות תיקונים" שמעולם לא ביקשתי! נמאס כבר מהחיובים האלה.',
        options: [
          {
            id: 'l_t1_blame',
            text: 'שירות תיקונים לא מתווסף מעצמו, כנראה חתמת עליו במרכז השירות כששדרגת מכשיר ופשוט שכחת.',
            isOptimal: false,
            frustrationPercent: 100,
            frustrationState: 'boiling',
            feedbackTitle: '❌ תגובה מאשימה (100% תסכול)',
            feedbackText: 'האשמת הלקוח ("פשוט שכחת") מחריפה את הכעס. פתחו בהכרה בקושי שלו.'
          },
          {
            id: 'l_t1_optimal',
            text: 'אני מבין לגמרי כמה מתסכל לראות בחשבונית חיוב של 29 ש"ח על שירות שלא זכור לך שביקשת. בוא נבדוק יחד כעת במערכת מתי ועל איזה מנוי הופעל השירות.',
            isOptimal: true,
            frustrationPercent: 55,
            frustrationState: 'calming',
            discoveredClue: 'הוכר הקושי (חיוב 29 ש"ח)',
            feedbackTitle: '✅ פתיחה אמפתית! (התסכול ירד ל-55%)',
            feedbackText: 'הכרתם בתסכול של ליאור בלי להתגונן והזמנתם לבדיקה משותפת.'
          },
          {
            id: 'l_t1_false_promise',
            text: 'אל תכעס! עוד לפני שאני בודק אני מבטיח לזכות אותך על שנה אחורה בחשבון הבא!',
            isOptimal: false,
            frustrationPercent: 85,
            frustrationState: 'boiling',
            feedbackTitle: '⚠️ הבטחת שווא שאינה בידי הנציג (85% תסכול)',
            feedbackText: 'אסור להבטיח זיכוי רטרואקטיבי לפני בדיקת העובדות במערכת.'
          }
        ]
      },
      {
        turnNumber: 2,
        promptLegend: 'שלב 2 מתוך 3 (התייחסות לעובדות): שיקוף הנתונים בענייניות:',
        customerOpeningMessage:
          'תודה. יש לי שני קווים בחשבון – הקו שלי והקו של הבן שלי, ואף אחד מאיתנו לא הכניס מכשיר לתיקון.',
        options: [
          {
            id: 'l_t2_optimal',
            text: 'אני רואה בשני הקווים שלכם שהשירות של ה-29 ש"ח משויך לקו שמסתיים ב-715 של הבן שלך, והוא הופעל לפני 4 חודשים במעמד רכישת המכשיר שלו.',
            isOptimal: true,
            frustrationPercent: 30,
            frustrationState: 'calming',
            discoveredClue: 'עובדות: שירות תיקונים בקו 715 של הבן',
            feedbackTitle: '✅ התייחסות מדויקת לעובדות! (התסכול ירד ל-30%)',
            feedbackText: 'שיקפתם בשקיפות ובדיוק באיזה משני הקווים קיים השירות.'
          },
          {
            id: 'l_t2_guess',
            text: 'כנראה הבן שלך לחץ על באנר פרסומי באפליקציה והצטרף לשירות בעצמו.',
            isOptimal: false,
            frustrationPercent: 80,
            frustrationState: 'boiling',
            feedbackTitle: '❌ השערה מאשימה (80% תסכול)',
            feedbackText: 'הימנעו מניחושים מאשימים ובדקו את הנתון המדויק במערכת.'
          },
          {
            id: 'l_t2_deflect',
            text: 'אשלח לך את העתק החוזה למייל ותחפש שם את הסעיף של התיקונים.',
            isOptimal: false,
            frustrationPercent: 90,
            frustrationState: 'boiling',
            feedbackTitle: '❌ נפנוף הלקוח (90% תסכול)',
            feedbackText: 'הלקוח כבר בשיחה – הציגו לו את העובדות כעת.'
          }
        ]
      },
      {
        turnNumber: 3,
        promptLegend: 'שלב 3 מתוך 3 (צעד המשך ברור ללא הבטחת שווא):',
        customerOpeningMessage:
          'אה, נכון, קנינו לו מכשיר לפני 4 חודשים אבל אנחנו ממש לא צריכים את שירות התיקונים הזה. איך מתקדמים?',
        options: [
          {
            id: 'l_t3_optimal',
            text: 'כצעד המשך מיידי, אני מסיר לך כבר עכשיו בשיחה את שירות התיקונים מקו 715 כך שהחיוב של 29 ש"ח ייפסק מהיום, ושולח לך SMS עם אישור הביטול – מתאים?',
            isOptimal: true,
            frustrationPercent: 10,
            frustrationState: 'calm',
            discoveredClue: 'צעד המשך: הסרת השירות מקו 715 + אישור SMS',
            customerFinalReply: 'מצוין! כן, תסיר אותו עכשיו ותשלח לי אישור. תודה על השירות הענייני!',
            feedbackTitle: '🏆 התסכול ירד ל-10%! צעד המשך ברור ואמין!',
            feedbackText: 'הצעתם פעולה מעשית שבסמכותכם לבצע מיד בשיחה ללא הבטחות שווא.'
          },
          {
            id: 'l_t3_false_promise',
            text: 'מבטיח לבטל את השירות וגם לתת לבן שלך מכשיר חדש במתנה בשנה הבאה!',
            isOptimal: false,
            frustrationPercent: 75,
            frustrationState: 'boiling',
            feedbackTitle: '❌ הבטחת שווא שאינה בידי הנציג (75% תסכול)',
            feedbackText: 'הבטחה למכשיר מתנה אינה בסמכות הנציג ופוגעת באמינות.'
          },
          {
            id: 'l_t3_vague',
            text: 'אי אפשר לבטל בטלפון, תצטרך להגיע פיזית למרכז השירות בעיר שלך.',
            isOptimal: false,
            frustrationPercent: 95,
            frustrationState: 'boiling',
            feedbackTitle: '❌ טרטור הלקוח ללא צעד המשך (95% תסכול)',
            feedbackText: 'בצעו עבור הלקוח את צעד ההמשך שנמצא בסמכותכם כעת.'
          }
        ]
      }
    ]
  },

  data_package: {
    caseId: 'data_package',
    customerName: 'נועה ברק • לקוחת סלקום',
    customerAvatar: 'נב',
    customerSub: 'מנוי סלולר • תקלה בהפעלת כרטיס eSIM',
    initialClue: 'פתיחה: תקועה שעתיים בלי קו בהחלפת eSIM',
    turns: [
      {
        turnNumber: 1,
        promptLegend: 'שלב 1 מתוך 3 (הכרה בקושי): איך תפתחו את המענה לנועה?',
        customerOpeningMessage:
          'אני מתקשרת מטלפון של חברה! ניסיתי להעביר את הקו שלי ל-eSIM במכשיר החדש דרך האתר שלכם וכבר שעתיים שאני מנותקת לגמרי בלי קו!',
        options: [
          {
            id: 'n_t1_blame',
            text: 'אם הקו התנתק סימן שסרקת את קוד ה-QR בלי חיבור ל-Wi-Fi יציב כמו שכתוב בהוראות.',
            isOptimal: false,
            frustrationPercent: 100,
            frustrationState: 'boiling',
            feedbackTitle: '❌ תגובה מאשימה (100% תסכול)',
            feedbackText: 'האשמת הלקוחה כשהיא מנותקת מקו הסלולר שלה מקפיצה את התסכול לשיא.'
          },
          {
            id: 'n_t1_optimal',
            text: 'מבין לגמרי כמה זה מלחיץ ומתסכל להישאר שעתיים בלי קו פעיל באמצע היום. בואי נבדוק יחד כעת את סטטוס ה-eSIM במערכת ונחזיר לך את הקו לפעולה.',
            isOptimal: true,
            frustrationPercent: 50,
            frustrationState: 'calming',
            discoveredClue: 'הוכר הקושי בניתוק הקו לשעתיים',
            feedbackTitle: '✅ הכרה בקושי! (התסכול ירד ל-50%)',
            feedbackText: 'הכרתם בלחץ של נועה והרגעתם אותה עם נכונות לבדיקה מיידית.'
          },
          {
            id: 'n_t1_jump',
            text: 'אל תדאגי, אני שולח לך עכשיו שליח מיוחד עד הבית עם כרטיס סים פיזי תוך 20 דקות בחינם!',
            isOptimal: false,
            frustrationPercent: 80,
            frustrationState: 'boiling',
            feedbackTitle: '⚠️ הבטחת שווא שאינה בידי הנציג (80% תסכול)',
            feedbackText: 'אין לנציג אפשרות לשלוח שליח תוך 20 דקות, ו-eSIM מופעל דיגיטלית מרחוק.'
          }
        ]
      },
      {
        turnNumber: 2,
        promptLegend: 'שלב 2 מתוך 3 (התייחסות לעובדות): שיקוף נתוני הפנייה:',
        customerOpeningMessage:
          'סרקתי את קוד ה-QR שקיבלתי במייל למכשיר האייפון החדש, אבל על המסך מופיעה הודעה "ממתין להפעלה" כבר שעתיים והמכשיר הישן כבר התנתק.',
        options: [
          {
            id: 'n_t2_optimal',
            text: 'תודה על המיקוד: את מציינת שהמכשיר הישן כבר נותק ושהאייפון החדש תקוע על "ממתין להפעלה" לאחר סריקת קוד ה-QR. אני רואה במערכת שהאקטיבציה אכן נעצרה בשלב האימות הסופי.',
            isOptimal: true,
            frustrationPercent: 25,
            frustrationState: 'calming',
            discoveredClue: 'עובדות: אקטיבציית ה-eSIM נעצרה בשלב האימות',
            feedbackTitle: '✅ התייחסות עניינית לעובדות! (התסכול ירד ל-25%)',
            feedbackText: 'שיקפתם במדויק את העובדות שנועה מסרה וחיברתם אותן לממצא במערכת.'
          },
          {
            id: 'n_t2_blame',
            text: 'כנראה קנית אייפון מיבואן לא רשמי שלא תומך ב-eSIM של ישראל.',
            isOptimal: false,
            frustrationPercent: 85,
            frustrationState: 'boiling',
            feedbackTitle: '❌ האשמת הציוד של הלקוחה ללא בדיקה (85% תסכול)',
            feedbackText: 'הימנעו מהטלת דופי במכשיר של הלקוחה לפני בדיקת הקו במערכת.'
          },
          {
            id: 'n_t2_irrelevant',
            text: 'הבנתי. בזמן שאנחנו מדברים, תרצי לשמוע על חבילת אינטרנט ביתי בסיבים?',
            isOptimal: false,
            frustrationPercent: 95,
            frustrationState: 'boiling',
            feedbackTitle: '❌ הצעת מכירה לא קשורה (95% תסכול)',
            feedbackText: 'הלקוחה מנותקת מקו הסלולר שלה – התמקדו בפרטי התקלה שלה בלבד.'
          }
        ]
      },
      {
        turnNumber: 3,
        promptLegend: 'שלב 3 מתוך 3 (צעד המשך ברור ללא הבטחת שווא):',
        customerOpeningMessage:
          'בדיוק! אז מה אנחנו עושים עכשיו כדי שהאייפון החדש שלי יתחבר לרשת?',
        options: [
          {
            id: 'n_t3_false_promise',
            text: 'מבטיח לזכות אותך על חצי שנה של מנוי סלולר בגלל השעתיים שהיית בלי קו!',
            isOptimal: false,
            frustrationPercent: 75,
            frustrationState: 'boiling',
            feedbackTitle: '❌ הבטחה שאינה בידי הנציג (75% תסכול)',
            feedbackText: 'הבטחת חצי שנה חינם אינה בסמכות הנציג ואינה מחברת לה את הקו.'
          },
          {
            id: 'n_t3_optimal',
            text: 'כצעד המשך מיידי, אני משחרר כעת במערכת את חסימת האימות ושולח לך למייל קוד QR חדש ופעיל – תסרקי אותו עכשיו כשאנחנו יחד על הקו כדי שנוודא שהקליטה עולה.',
            isOptimal: true,
            frustrationPercent: 10,
            frustrationState: 'calm',
            discoveredClue: 'צעד המשך: שחרור אימות + שליחת QR חדש בשיחה',
            customerFinalReply: 'הנה סרקתי עכשיו והקליטה עלתה! איזה הקלה, תודה רבה שעזרת לי על הקו!',
            feedbackTitle: '🏆 התסכול ירד ל-10%! צעד המשך ברור ומכבד!',
            feedbackText: 'ביצעתם צעד המשך מעשי ומיידי שפתר את התקלה בליווי הלקוחה.'
          },
          {
            id: 'n_t3_vague',
            text: 'תחכי עד מחר בבוקר ואם זה לא יסתדר מעצמו תתקשרי שוב.',
            isOptimal: false,
            frustrationPercent: 95,
            frustrationState: 'boiling',
            feedbackTitle: '❌ השארת הלקוחה מנותקת ללא פתרון (95% תסכול)',
            feedbackText: 'אל תשאירו לקוחה בלי קו סלולרי כשאפשר לשחרר את האקטיבציה כעת.'
          }
        ]
      }
    ]
  }
};

/**
 * Initializes the multi-case Service Chat Simulator and Frustration Level Meter.
 */
function initChatFrustrationSimulator() {
  const caseTabButtons = document.querySelectorAll('.case-tab-btn');
  const turnBadge = document.getElementById('simulator-turn-badge');
  const turnHeading = document.getElementById('sim-turn-heading');
  const optionsContainer = document.getElementById('sim-options-container');
  const chatFeed = document.getElementById('chat-messages-feed');

  const chatCustomerAvatar = document.getElementById('chat-customer-avatar');
  const chatCustomerName = document.getElementById('chat-customer-name');
  const chatCustomerSub = document.getElementById('chat-customer-sub');
  const crmCluesList = document.getElementById('crm-clues-list');

  const feedbackBox = document.getElementById('sim-feedback-box');
  const feedbackIcon = document.getElementById('sim-feedback-icon');
  const feedbackTitle = document.getElementById('sim-feedback-title');
  const feedbackText = document.getElementById('sim-feedback-text');
  const retryBtn = document.getElementById('sim-retry-btn');
  const nextBtn = document.getElementById('sim-next-btn');
  const switchCaseBtn = document.getElementById('sim-switch-case-btn');
  const restartTopBtn = document.getElementById('sim-restart-top-btn');

  const characterStage = document.getElementById('character-stage');
  const characterSvgWrapper = document.getElementById('character-svg-wrapper');
  const characterMoodTitle = document.getElementById('character-mood-title');
  const characterMoodDesc = document.getElementById('character-mood-desc');
  const srLiveRegion = document.getElementById('simulator-sr-live');

  let activeCaseKey = 'billing_inquiry';
  let currentTurnIndex = 0;
  let collectedClues = [];

  /**
   * Updates the 3-step CRM Diagnostic Stepper UI aligned with Group 9's 3 pillars.
   */
  function updateDiagnosticStepper(activeStepIdx, allCompleted = false) {
    const stepLabels = [
      '1. הכרה בקושי שהלקוח מתאר',
      '2. התייחסות עניינית לעובדות',
      '3. צעד המשך ברור ללא הבטחת שווא'
    ];
    for (let i = 0; i < 3; i += 1) {
      const stepEl = document.getElementById(`diag-step-${i + 1}`);
      if (!stepEl) continue;
      stepEl.classList.remove('pending-step', 'active-step', 'completed-step');

      if (allCompleted || i < activeStepIdx) {
        stepEl.classList.add('completed-step');
        stepEl.innerHTML = `
          <span class="small fw-bold">${stepLabels[i]}</span>
          <span class="diag-step-badge badge rounded-pill">✔ הושלם</span>
        `;
      } else if (i === activeStepIdx) {
        stepEl.classList.add('active-step');
        stepEl.innerHTML = `
          <span class="small fw-bold">${stepLabels[i]}</span>
          <span class="diag-step-badge badge rounded-pill">כעת בביצוע</span>
        `;
      } else {
        stepEl.classList.add('pending-step');
        stepEl.innerHTML = `
          <span class="small fw-semibold">${stepLabels[i]}</span>
          <span class="diag-step-badge badge rounded-pill">ממתין</span>
        `;
      }
    }

    const ticketStatusBadge = document.getElementById('crm-ticket-status');
    if (ticketStatusBadge) {
      if (allCompleted) {
        ticketStatusBadge.className = 'badge bg-success-subtle text-success-emphasis small';
        ticketStatusBadge.textContent = '😊 לקוח רגוע ומרוצה';
      } else if (activeStepIdx >= 1) {
        ticketStatusBadge.className = 'badge bg-warning-subtle text-warning-emphasis small';
        ticketStatusBadge.textContent = '🤨 בתהליך הרגעה';
      } else {
        ticketStatusBadge.className = 'badge bg-danger-subtle text-danger-emphasis small';
        ticketStatusBadge.textContent = '😤 לקוח מתוסכל';
      }
    }
  }

  /**
   * Updates the Playful Frustration Level Meter UI and ARIA attributes.
   */
  function updateFrustrationMeter(frustrationPercent, stateKey) {
    const stateConfig = FRUSTRATION_STATES[stateKey] || FRUSTRATION_STATES.boiling;

    characterStage.classList.remove('state-foggy', 'state-clearing', 'state-sharp');
    characterStage.classList.add(stateConfig.cssClass);
    characterSvgWrapper.innerHTML = buildFrustrationGaugeSvg(
      frustrationPercent,
      stateConfig.strokeColor,
      stateConfig.textColor,
      stateConfig.emoji
    );

    characterMoodTitle.textContent = `${stateConfig.titlePrefix} (${frustrationPercent}%)`;
    characterMoodDesc.textContent = stateConfig.description;

    characterStage.setAttribute('aria-valuenow', String(frustrationPercent));
    characterStage.setAttribute(
      'aria-valuetext',
      `מפלס התסכול של הלקוח ${frustrationPercent} אחוזים: ${stateConfig.titlePrefix}`
    );

    srLiveRegion.textContent = `עדכון מד התסכול: ${frustrationPercent} אחוזים. ${stateConfig.titlePrefix}.`;
  }

  /**
   * Renders the CRM Clues Notepad items collected so far.
   */
  function renderCrmClues() {
    const slotTitles = ['פנייה:', 'שלב 1:', 'שלב 2:', 'שלב 3:'];
    crmCluesList.innerHTML = '';

    for (let i = 0; i < 4; i += 1) {
      const li = document.createElement('li');
      if (i < collectedClues.length) {
        li.className = 'crm-clue-chip clue-verified d-flex align-items-start gap-2';
        li.innerHTML = `
          <span class="text-success fw-bold" aria-hidden="true">✔</span>
          <div>
            <span class="fw-bold text-cellcom-purple">${slotTitles[i]}</span>
            <span> ${escapeHtml(collectedClues[i])}</span>
          </div>
        `;
      } else {
        li.className = 'crm-clue-chip d-flex align-items-center gap-2 text-muted';
        li.innerHTML = `
          <span aria-hidden="true">⏳</span>
          <span><strong>${slotTitles[i]}</strong> ממתין להשלמה...</span>
        `;
      }
      crmCluesList.appendChild(li);
    }
  }

  function appendChatBubble(sender, senderLabel, messageText, isSuboptimal = false) {
    const row = document.createElement('div');
    row.className = `chat-bubble-row ${sender === 'customer' ? 'bubble-customer' : 'bubble-rep'} ${isSuboptimal ? 'bubble-suboptimal' : ''
      }`;
    row.setAttribute('data-temp-bubble', sender === 'rep' ? 'true' : 'false');

    const meta = document.createElement('div');
    meta.className = 'chat-meta';
    meta.textContent = senderLabel;

    const bubble = document.createElement('div');
    bubble.className = 'chat-bubble';
    bubble.textContent = messageText;

    row.appendChild(meta);
    row.appendChild(bubble);
    chatFeed.appendChild(row);
    chatFeed.scrollTop = chatFeed.scrollHeight;
  }

  function removeLastRepAttemptBubble() {
    const tempBubbles = chatFeed.querySelectorAll('[data-temp-bubble="true"]');
    tempBubbles.forEach((el) => el.remove());
  }

  function loadCase(caseKey) {
    activeCaseKey = caseKey;
    currentTurnIndex = 0;
    const caseData = CHAT_CASES[activeCaseKey];

    caseTabButtons.forEach((btn) => {
      const isSelected = btn.getAttribute('data-case-id') === caseKey;
      btn.classList.toggle('active', isSelected);
      btn.setAttribute('aria-selected', String(isSelected));
    });

    chatCustomerAvatar.textContent = caseData.customerAvatar;
    chatCustomerName.textContent = caseData.customerName;
    chatCustomerSub.textContent = caseData.customerSub;

    collectedClues = [caseData.initialClue];
    renderCrmClues();
    updateDiagnosticStepper(0, false);

    chatFeed.innerHTML = '';
    updateFrustrationMeter(95, 'boiling');
    renderCurrentChatTurn(true);
  }

  function renderCurrentChatTurn(appendCustomerMsg = true) {
    const caseData = CHAT_CASES[activeCaseKey];
    const turnData = caseData.turns[currentTurnIndex];

    turnBadge.textContent = `שלב ${turnData.turnNumber} מתוך ${caseData.turns.length}`;
    turnHeading.textContent = turnData.promptLegend;
    updateDiagnosticStepper(currentTurnIndex, false);

    feedbackBox.classList.add('d-none');
    nextBtn.classList.add('d-none');
    switchCaseBtn.classList.add('d-none');

    if (appendCustomerMsg) {
      appendChatBubble(
        'customer',
        `${caseData.customerName.split('•')[0].trim()} • לקוח/ה`,
        turnData.customerOpeningMessage
      );
    }

    optionsContainer.innerHTML = '';

    turnData.options.forEach((option, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sim-option-btn w-100';
      btn.innerHTML = `<span class="fw-bold text-cellcom-purple ms-2">תגובה ${idx + 1}:</span> ${escapeHtml(
        option.text
      )}`;

      btn.addEventListener('click', () => handleChatOptionSelect(option, btn));
      optionsContainer.appendChild(btn);
    });
  }

  function handleChatOptionSelect(selectedOption, clickedBtn) {
    const caseData = CHAT_CASES[activeCaseKey];
    const allButtons = optionsContainer.querySelectorAll('.sim-option-btn');
    allButtons.forEach((btn) => {
      btn.classList.remove('selected-optimal', 'selected-suboptimal');
      btn.disabled = true;
    });

    removeLastRepAttemptBubble();

    appendChatBubble(
      'rep',
      'את/ה (נציג/ת שירות סלקום)',
      selectedOption.text,
      !selectedOption.isOptimal
    );

    updateFrustrationMeter(selectedOption.frustrationPercent, selectedOption.frustrationState);

    feedbackBox.classList.remove('d-none', 'feedback-success', 'feedback-warning', 'feedback-danger');

    if (selectedOption.isOptimal) {
      clickedBtn.classList.add('selected-optimal');
      feedbackBox.classList.add('feedback-success');
      feedbackIcon.textContent = '🌟';

      const tempBubbles = chatFeed.querySelectorAll('[data-temp-bubble="true"]');
      tempBubbles.forEach((el) => el.setAttribute('data-temp-bubble', 'locked'));

      if (selectedOption.discoveredClue && !collectedClues.includes(selectedOption.discoveredClue)) {
        collectedClues.push(selectedOption.discoveredClue);
        renderCrmClues();
      }

      retryBtn.classList.add('d-none');

      if (currentTurnIndex < caseData.turns.length - 1) {
        updateDiagnosticStepper(currentTurnIndex + 1, false);
        nextBtn.classList.remove('d-none');
      } else {
        updateDiagnosticStepper(currentTurnIndex, true);
        if (selectedOption.customerFinalReply) {
          appendChatBubble(
            'customer',
            `${caseData.customerName.split('•')[0].trim()} • לקוח/ה`,
            selectedOption.customerFinalReply
          );
        }
        nextBtn.classList.add('d-none');
        switchCaseBtn.classList.remove('d-none');
      }
    } else {
      clickedBtn.classList.add('selected-suboptimal');
      feedbackBox.classList.add(
        selectedOption.frustrationPercent >= 85 ? 'feedback-danger' : 'feedback-warning'
      );
      feedbackIcon.textContent = '⚠️';
      retryBtn.classList.remove('d-none');
      nextBtn.classList.add('d-none');
    }

    feedbackTitle.textContent = selectedOption.feedbackTitle;
    feedbackText.textContent = selectedOption.feedbackText;
    chatFeed.scrollTop = chatFeed.scrollHeight;
    feedbackBox.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  retryBtn.addEventListener('click', () => {
    removeLastRepAttemptBubble();
    const allButtons = optionsContainer.querySelectorAll('.sim-option-btn');
    allButtons.forEach((btn) => {
      btn.classList.remove('selected-optimal', 'selected-suboptimal');
      btn.disabled = false;
    });
    feedbackBox.classList.add('d-none');
    if (allButtons[0]) allButtons[0].focus();
  });

  nextBtn.addEventListener('click', () => {
    const caseData = CHAT_CASES[activeCaseKey];
    if (currentTurnIndex < caseData.turns.length - 1) {
      currentTurnIndex += 1;
      renderCurrentChatTurn(true);
      const firstBtn = optionsContainer.querySelector('.sim-option-btn');
      if (firstBtn) firstBtn.focus();
    }
  });

  switchCaseBtn.addEventListener('click', () => {
    const nextCaseKey = activeCaseKey === 'billing_inquiry' ? 'data_package' : 'billing_inquiry';
    loadCase(nextCaseKey);
  });

  restartTopBtn.addEventListener('click', () => {
    loadCase(activeCaseKey);
  });

  caseTabButtons.forEach((tabBtn) => {
    tabBtn.addEventListener('click', () => {
      const targetCase = tabBtn.getAttribute('data-case-id');
      if (targetCase) {
        loadCase(targetCase);
      }
    });
  });

  loadCase('billing_inquiry');
}

/* ==========================================================================
   4. Learning Assessment Form Validator & 5-State Evaluator (Segment 5)
   ========================================================================== */

const FEEDBACK_STATE = {
  MISSING: 'state-missing',
  INSTRUCTION_ERROR: 'state-instruction-error',
  CORRECT: 'state-correct',
  PARTIAL: 'state-partial',
  INCORRECT: 'state-incorrect'
};

const BLOCK_STATE_CLASS = {
  [FEEDBACK_STATE.MISSING]: 'block-missing',
  [FEEDBACK_STATE.INSTRUCTION_ERROR]: 'block-instruction-error',
  [FEEDBACK_STATE.CORRECT]: 'block-correct',
  [FEEDBACK_STATE.PARTIAL]: 'block-partial',
  [FEEDBACK_STATE.INCORRECT]: 'block-incorrect'
};

/**
 * Shared semantic patterns for Question 3 (open-ended response) so live indicator pills
 * and final form evaluation stay strictly synchronized without regex duplication.
 */
const Q3_SEMANTIC_PATTERNS = {
  empathy: /(מבין|מבינה|מתסכל|מבאס|מצטער|לא נעים|קשה|משבש|מפריע|צודק|בהחלט)/,
  facts: /(מחשב|לפטופ|נייד|חדר ה?עבודה|ניתוק|מתנתק|התנתקו|וויפיי|ווייפיי|wi-fi|wifi|אלחוטי|ארבעה ימים|4 ימים|בסלון)/,
  nextStep: /(נבדוק|אבדוק|בודק|בדיקה|בדיקת|נריץ|אריץ|אבחון|לייצב|נייצב|ייצוב|נסתכל|נטפל|יחד|עכשיו|כעת|מרחוק|תדר|ערוץ)/,
  falsePromiseOrBlame: /(מבטיח לך זיכוי|חינם לכל השנה|פיצוי של אלף|אשמתך|בעיה שלך|לא קראת)/
};

/**
 * Detects the three pedagogical anchors and anti-patterns in Question 3 open text.
 * @param {string} rawText
 * @returns {{ hasEmpathy: boolean, hasFacts: boolean, hasAction: boolean, hasFalsePromiseOrBlame: boolean }}
 */
function detectQ3SemanticAnchors(rawText) {
  const normalized = String(rawText || '').toLowerCase();
  return {
    hasEmpathy: Q3_SEMANTIC_PATTERNS.empathy.test(normalized),
    hasFacts: Q3_SEMANTIC_PATTERNS.facts.test(normalized),
    hasAction: Q3_SEMANTIC_PATTERNS.nextStep.test(normalized),
    hasFalsePromiseOrBlame: Q3_SEMANTIC_PATTERNS.falsePromiseOrBlame.test(normalized)
  };
}

function renderQuestionFeedback(feedbackEl, blockEl, state, badgeLabel, messageHtml) {
  feedbackEl.className = `question-feedback mt-3 ${state}`;
  feedbackEl.innerHTML = `
    <div class="fw-bold mb-1">${badgeLabel}</div>
    <div class="small">${messageHtml}</div>
  `;

  if (blockEl) {
    blockEl.classList.remove(
      'block-missing',
      'block-instruction-error',
      'block-correct',
      'block-partial',
      'block-incorrect'
    );
    const blockClass = BLOCK_STATE_CLASS[state];
    if (blockClass) {
      blockEl.classList.add(blockClass);
    }
  }
}

function initAssessmentForm() {
  const form = document.getElementById('assessment-form');
  const resetBtn = document.getElementById('reset-assessment-btn');

  if (!form) return;

  const optionCards = Array.from(form.querySelectorAll('.custom-option-check'));
  const repNameInputEl = document.getElementById('rep-name-input');
  const repNameCharBadge = document.getElementById('rep-name-char-badge');
  const q2CounterBadge = document.getElementById('q2-counter-badge');
  const q3Textarea = document.getElementById('q3-summary-textarea');
  const q3WordBadge = document.getElementById('q3-word-badge');
  const q3CharBadge = document.getElementById('q3-char-badge');
  const pillEmpathy = document.getElementById('live-pill-empathy');
  const pillFacts = document.getElementById('live-pill-facts');
  const pillAction = document.getElementById('live-pill-action');

  function updateRepNameCharBadge() {
    if (!repNameInputEl || !repNameCharBadge) return;
    const len = repNameInputEl.value.length;
    repNameCharBadge.textContent = `${len} / 25 תווים`;
    repNameCharBadge.className =
      len >= 2 && len <= 25
        ? 'badge bg-success-subtle text-success-emphasis border'
        : 'badge bg-purple-subtle text-purple-emphasis';
  }

  if (repNameInputEl) {
    repNameInputEl.addEventListener('input', updateRepNameCharBadge);
  }

  function updateQ2Counter() {
    if (!q2CounterBadge) return;
    const checkedCount = form.querySelectorAll('.q2-checkbox:checked').length;
    q2CounterBadge.textContent = `נבחרו: ${checkedCount} מתוך 3`;
    q2CounterBadge.className =
      checkedCount === 3
        ? 'badge bg-success px-3 py-2'
        : checkedCount > 3
          ? 'badge bg-danger px-3 py-2'
          : 'badge bg-secondary px-3 py-2';
  }

  function updateQ3LiveSemanticPills() {
    if (!q3Textarea) return;
    const rawLength = q3Textarea.value.length;
    const raw = q3Textarea.value.trim();
    const words = raw.split(/\s+/).filter(Boolean);

    if (q3WordBadge) {
      q3WordBadge.textContent = `${words.length} מילים (מינימום 5)`;
      q3WordBadge.className =
        words.length >= 5
          ? 'badge bg-success-subtle text-success-emphasis border px-3 py-1'
          : 'badge bg-light text-secondary border px-3 py-1';
    }

    if (q3CharBadge) {
      q3CharBadge.textContent = `${rawLength} / 250 תווים`;
      q3CharBadge.className =
        rawLength >= 240
          ? 'badge bg-warning-subtle text-warning-emphasis border px-3 py-1'
          : 'badge bg-purple-subtle text-purple-emphasis px-3 py-1';
    }

    const { hasEmpathy, hasFacts, hasAction } = detectQ3SemanticAnchors(raw);

    if (pillEmpathy) {
      pillEmpathy.classList.toggle('anchor-detected', hasEmpathy);
      pillEmpathy.textContent = `${hasEmpathy ? '✔' : '⚪'} 1. הכרה בקושי (אמפתיה)`;
    }
    if (pillFacts) {
      pillFacts.classList.toggle('anchor-detected', hasFacts);
      pillFacts.textContent = `${hasFacts ? '✔' : '⚪'} 2. עובדות (מחשב / חדר עבודה / 4 ימים)`;
    }
    if (pillAction) {
      pillAction.classList.toggle('anchor-detected', hasAction);
      pillAction.textContent = `${hasAction ? '✔' : '⚪'} 3. צעד המשך ברור (בדיקה / ייצוב)`;
    }
  }

  function syncOptionCardSelectionStyles() {
    optionCards.forEach((card) => {
      const input = card.querySelector('.form-check-input');
      if (input) {
        card.classList.toggle('is-selected', input.checked);
      }
    });
    updateQ2Counter();
  }

  optionCards.forEach((card) => {
    const input = card.querySelector('.form-check-input');
    if (!input) return;

    input.addEventListener('change', syncOptionCardSelectionStyles);

    card.addEventListener('click', (event) => {
      if (event.target === card) {
        if (input.type === 'radio') {
          input.checked = true;
        } else if (input.type === 'checkbox') {
          input.checked = !input.checked;
        }
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });

    // Keyboard accessibility: allow Tab to visit EVERY option card (including all radio cards)
    // and select/toggle via Space or Enter
    card.addEventListener('keydown', (event) => {
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault();
        if (input.type === 'radio') {
          input.checked = true;
        } else if (input.type === 'checkbox') {
          input.checked = !input.checked;
        }
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
  });

  // Custom Styled Select Dropdown Controller for Question 1 (B)
  const nativeSelect = document.getElementById('q1b-select');
  const customTrigger = document.getElementById('q1b-custom-trigger');
  const customTriggerText = document.getElementById('q1b-custom-trigger-text');
  const customMenu = document.getElementById('q1b-custom-menu');
  const customOptions = Array.from(document.querySelectorAll('.custom-select-option'));

  function closeCustomSelect() {
    if (!customTrigger || !customMenu) return;
    customTrigger.setAttribute('aria-expanded', 'false');
    customMenu.classList.add('d-none');
  }

  function openCustomSelect(focusFirstOption = false) {
    if (!customTrigger || !customMenu) return;
    customTrigger.setAttribute('aria-expanded', 'true');
    customMenu.classList.remove('d-none');
    if (focusFirstOption) {
      const selectedOpt = customOptions.find((o) => o.getAttribute('aria-selected') === 'true');
      const targetOpt = selectedOpt || customOptions[0];
      if (targetOpt) targetOpt.focus();
    }
  }

  function selectCustomOption(value, labelText) {
    if (!nativeSelect || !customTrigger || !customTriggerText) return;
    nativeSelect.value = value;
    customTriggerText.textContent = labelText;
    customTrigger.classList.toggle('has-value', Boolean(value));

    customOptions.forEach((opt) => {
      const isMatch = Boolean(value) && opt.getAttribute('data-value') === value;
      opt.setAttribute('aria-selected', String(isMatch));
    });

    closeCustomSelect();
  }

  if (customTrigger && customMenu) {
    customTrigger.addEventListener('click', () => {
      const isExpanded = customTrigger.getAttribute('aria-expanded') === 'true';
      if (isExpanded) {
        closeCustomSelect();
      } else {
        // Mouse click opens menu without auto-highlighting the first option
        openCustomSelect(false);
      }
    });

    customTrigger.addEventListener('keydown', (e) => {
      if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        const isExpanded = customTrigger.getAttribute('aria-expanded') === 'true';
        if (isExpanded) {
          closeCustomSelect();
        } else {
          // Open menu cleanly; next Tab or ArrowDown moves orange focus ring through options
          openCustomSelect(false);
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        openCustomSelect(true);
      } else if (e.key === 'Escape') {
        closeCustomSelect();
      }
    });

    customOptions.forEach((opt, idx) => {
      opt.addEventListener('click', () => {
        selectCustomOption(opt.getAttribute('data-value'), opt.textContent.trim());
        customTrigger.focus();
      });

      opt.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          selectCustomOption(opt.getAttribute('data-value'), opt.textContent.trim());
          customTrigger.focus();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          closeCustomSelect();
          customTrigger.focus();
        } else if (e.key === 'ArrowDown') {
          e.preventDefault();
          const nextOpt = customOptions[(idx + 1) % customOptions.length];
          if (nextOpt) nextOpt.focus();
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          const prevOpt = customOptions[(idx - 1 + customOptions.length) % customOptions.length];
          if (prevOpt) prevOpt.focus();
        }
      });
    });

    document.addEventListener('click', (e) => {
      const wrapper = document.getElementById('q1b-custom-select-wrapper');
      if (wrapper && !wrapper.contains(e.target)) {
        closeCustomSelect();
      }
    });
  }

  if (q3Textarea) {
    q3Textarea.addEventListener('input', updateQ3LiveSemanticPills);
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    evaluateAssessmentForm(false);
  });

  if (resetBtn) {
    resetBtn.addEventListener('click', () => {
      if (want_to_save) return;
      form.reset();
      renderLearnerName();
      syncOptionCardSelectionStyles();
      updateRepNameCharBadge();
      updateQ3LiveSemanticPills();
      selectCustomOption('', 'בחרו את ההסבר המדויק מהרשימה...');
      clearAllAssessmentFeedback();
      const repNameInput = document.getElementById('rep-name-input');
      if (repNameInput) repNameInput.focus();
    });
  }

  // If re-entering an already submitted attempt in Moodle (Review mode), restore answers, show feedback, and lock form
  if (isScormConnected) {
    const rawSuspendData = getScormValue('cmi.suspend_data');
    if (rawSuspendData) {
      try {
        const savedState = JSON.parse(rawSuspendData);
        if (savedState && savedState.submitted) {
          if (repNameInputEl && savedState.repName) {
            repNameInputEl.value = savedState.repName;
          }
          if (savedState.q1a) {
            const radioEl = form.querySelector(
              `input[name="q1Radio"][value="${savedState.q1a}"]`
            );
            if (radioEl) radioEl.checked = true;
          }
          if (savedState.q1b) {
            const matchingOpt = customOptions.find(
              (o) => o.getAttribute('data-value') === savedState.q1b
            );
            if (matchingOpt) {
              selectCustomOption(savedState.q1b, matchingOpt.textContent.trim());
            }
          }
          if (Array.isArray(savedState.q2)) {
            const allQ2Boxes = form.querySelectorAll('.q2-checkbox');
            allQ2Boxes.forEach((cb) => {
              cb.checked = savedState.q2.includes(cb.value);
            });
          }
          if (q3Textarea && typeof savedState.q3 === 'string') {
            q3Textarea.value = savedState.q3;
          }
          if (savedState.q4) {
            const q4RadioEl = form.querySelector(
              `input[name="q4Radio"][value="${savedState.q4}"]`
            );
            if (q4RadioEl) q4RadioEl.checked = true;
          }

          syncOptionCardSelectionStyles();
          updateRepNameCharBadge();
          updateQ3LiveSemanticPills();
          evaluateAssessmentForm(true, savedState.durationDisplay);
        }
      } catch (err) {
        console.warn('[SCORM] Could not parse suspend_data for review restoration:', err);
      }
    }
  }
}

function clearAllAssessmentFeedback() {
  const feedbackBoxes = document.querySelectorAll('.question-feedback');
  feedbackBoxes.forEach((box) => {
    box.className = 'question-feedback mt-3 d-none';
    box.innerHTML = '';
  });

  const blocks = document.querySelectorAll('.question-block');
  blocks.forEach((block) => {
    block.classList.remove(
      'block-missing',
      'block-instruction-error',
      'block-correct',
      'block-partial',
      'block-incorrect'
    );
  });

  const globalSummary = document.getElementById('assessment-global-summary');
  if (globalSummary) {
    globalSummary.className = 'd-none mb-4 p-4 rounded-4';
    globalSummary.innerHTML = '';
  }
}

/**
 * Evaluates all fields in the Assessment Form for Group 9's unit ("Responding to a Frustrated Customer"),
 * providing detailed pedagogical feedback, enforcing the Core Rule gate, and reporting results to SCORM 1.2.
 */
function evaluateAssessmentForm(isRestoringReview = false, savedDurationDisplay = '') {
  // Prevent double submission once want_to_save is true
  if (want_to_save && !isRestoringReview) {
    return;
  }

  // Clear any previous partial/missing validation messages before re-evaluating
  clearAllAssessmentFeedback();

  const statusCounts = {
    missing: 0,
    instructionError: 0,
    correct: 0,
    partial: 0,
    incorrect: 0
  };

  const pendingFeedbackItems = [];
  interactionsBatch = [];
  const submissionTime = getCurrentScormTime();

  const Q1A_LETTER_MAP = {
    blaming_response: 'a',
    empathetic_actionable: 'b',
    false_promise: 'c',
    dismissive_vague: 'd'
  };

  const Q1B_LETTER_MAP = {
    broken_trust_escalation: 'a',
    prefer_monetary_credit: 'b',
    no_action_on_first_sentence: 'c'
  };

  const Q2_LETTER_MAP = {
    valid_acknowledge_difficulty: 'a',
    invalid_blame_hotspot: 'b',
    valid_reference_facts: 'c',
    invalid_false_promise: 'd',
    valid_clear_next_step: 'e',
    invalid_deflect_campus: 'f'
  };

  const Q4_LETTER_MAP = {
    promise_cancel_before_check: 'a',
    promise_credit_before_check: 'b',
    acknowledge_verify_no_promise: 'c',
    speculate_deflect_email: 'd'
  };

  function queueQuestionFeedback(feedbackEl, blockEl, state, badgeLabel, messageHtml) {
    pendingFeedbackItems.push({
      feedbackEl,
      blockEl,
      state,
      badgeLabel,
      messageHtml
    });
  }

  // -------------------------------------------------------------------------
  // 1. Representative Name (<input type="text"> 2 to 25 characters)
  // -------------------------------------------------------------------------
  const repNameInput = document.getElementById('rep-name-input');
  const repNameFeedback = document.getElementById('rep-name-feedback');
  const repNameBlock = document.getElementById('block-rep-name');
  const rawName = repNameInput.value.trim();
  const hasDigitsRegex = /\d/;
  const validLettersRegex = /^[A-Za-z\u0590-\u05FF\s'-]{2,25}$/;

  if (rawName.length === 0) {
    statusCounts.missing += 1;
    queueQuestionFeedback(
      repNameFeedback,
      repNameBlock,
      FEEDBACK_STATE.MISSING,
      '⚠️ תשובה חסרה (שדה חובה)',
      'לא הזנתם שם נציג/ה. אנא הזינו את שמכם (בין 2 ל-25 אותיות ללא ספרות).'
    );
  } else if (rawName.length > 25 || hasDigitsRegex.test(rawName) || !validLettersRegex.test(rawName)) {
    statusCounts.instructionError += 1;
    queueQuestionFeedback(
      repNameFeedback,
      repNameBlock,
      FEEDBACK_STATE.INSTRUCTION_ERROR,
      '🚫 אי-עמידה בהנחיות הקלט (שגיאת אימות)',
      'השם שהוזן אינו עומד בהנחיות: יש להזין בין <strong>2 ל-25 אותיות</strong> בעברית או באנגלית, <strong>ללא ספרות או תווים מיוחדים</strong>.'
    );
  } else {
    // Representative Name is an identification field, not counted in statusCounts.correct
    queueQuestionFeedback(
      repNameFeedback,
      repNameBlock,
      FEEDBACK_STATE.CORRECT,
      `✔ שדה תקין – שלום ${escapeHtml(rawName)}!`,
      'פרטי הנציג/ה הוזנו בהתאם להנחיות (עד 25 תווים).'
    );
  }

  // -------------------------------------------------------------------------
  // 2. Question 1 Part A (<input type="radio"> - Empathetic vs Blaming Response)
  // -------------------------------------------------------------------------
  const selectedQ1Radio = document.querySelector('input[name="q1Radio"]:checked');
  const q1aFeedback = document.getElementById('q1a-feedback');
  const q1Block = document.getElementById('block-q1');

  if (!selectedQ1Radio) {
    statusCounts.missing += 1;
    queueQuestionFeedback(
      q1aFeedback,
      q1Block,
      FEEDBACK_STATE.MISSING,
      '⚠️ תשובה חסרה בשאלה 1 (א\')',
      'לא בחרתם משפט פתיחה. אנא סמנו אפשרות אחת מתוך ארבע האפשרויות.'
    );
  } else if (selectedQ1Radio.value === 'empathetic_actionable') {
    statusCounts.correct += 1;
    queueQuestionFeedback(
      q1aFeedback,
      q1Block,
      FEEDBACK_STATE.CORRECT,
      '✅ תשובה נכונה! (תגובה אמפתית שמכירה בקושי ומציגה צעד המשך ברור)',
      '<strong>מה מועיל בניסוח זה:</strong> התגובה מכירה בתסכול של רונית, מתייחסת לעובדה שציינה (חיוב חריגה של 49 ש"ח למרות רכישת חבילת חו"ל) ומגדירה צעד המשך ברור (בדיקת פירוט השימושים בחו"ל יחד) – בלי להאשים ובלי להבטיח זיכוי מראש.'
    );
  } else if (selectedQ1Radio.value === 'blaming_response') {
    statusCounts.incorrect += 1;
    queueQuestionFeedback(
      q1aFeedback,
      q1Block,
      FEEDBACK_STATE.INCORRECT,
      '❌ תשובה שגויה (תגובה מאשימה ומתגוננת)',
      '<strong>מדוע ניסוח זה פוגע בשיחה:</strong> הטלת האחריות על הלקוחה ("התנאים הופיעו ב-SMS וחשוב לעקוב") מעצימה את התסכול ויוצרת ויכוח במקום לקדם בדיקה.<br><strong>דוגמה קצרה לשיפור:</strong> <em>"אני מבין כמה מתסכל לגלות חיוב חריגה של 49 ש"ח אחרי שרכשת חבילה מראש. בואי נפתח יחד עכשיו את פירוט השימושים בחו"ל ונראה מתי נוצר החיוב."</em>'
    );
  } else if (selectedQ1Radio.value === 'false_promise') {
    statusCounts.incorrect += 1;
    queueQuestionFeedback(
      q1aFeedback,
      q1Block,
      FEEDBACK_STATE.INCORRECT,
      '❌ תשובה שגויה (הבטחת זיכוי לפני בדיקת העובדות)',
      '<strong>מדוע ניסוח זה בעייתי:</strong> הבטחת זיכוי מלא על כל ה-49 ש"ח עוד לפני שבדקנו במערכת מה מקור החיוב היא הבטחה ללא בדיקה שעלולה ליצור משבר אמון.<br><strong>דוגמה קצרה לשיפור:</strong> <em>"אני מבין את התסכול מחיוב החריגה של 49 ש"ח. בואי נבדוק יחד כעת את פירוט השימושים בחו"ל ונראה אילו אפשרויות עומדות לרשותנו."</em>'
    );
  } else if (selectedQ1Radio.value === 'dismissive_vague') {
    statusCounts.incorrect += 1;
    queueQuestionFeedback(
      q1aFeedback,
      q1Block,
      FEEDBACK_STATE.INCORRECT,
      '❌ תשובה שגויה (קפיצה לזיהוי טכני תוך התעלמות מתסכול הלקוחה)',
      '<strong>מדוע ניסוח זה אינו מתאים:</strong> פתיחה בבקשת ת"ז ואמצעי תשלום ללא משפט קצר שמכיר בתסכול של רונית גורמת לה להרגיש שלא מקשיבים לה.<br><strong>דוגמה קצרה לשיפור:</strong> <em>"אני מבין כמה מתסכל לגלות חיוב חריגה של 49 ש"ח אחרי חופשה. מיד אבדוק איתך את פירוט החיוב במערכת."</em>'
    );
  }

  // -------------------------------------------------------------------------
  // 3. Question 1 Part B (<select> Dropdown)
  // -------------------------------------------------------------------------
  const q1bSelect = document.getElementById('q1b-select');
  const q1bFeedback = document.getElementById('q1b-feedback');

  if (!q1bSelect.value) {
    statusCounts.missing += 1;
    queueQuestionFeedback(
      q1bFeedback,
      q1Block,
      FEEDBACK_STATE.MISSING,
      '⚠️ תשובה חסרה בשאלה 1 (ב\')',
      'אנא בחרו תשובה מתוך תפריט הבחירה.'
    );
  } else if (q1bSelect.value === 'broken_trust_escalation') {
    statusCounts.correct += 1;
    queueQuestionFeedback(
      q1bFeedback,
      null,
      FEEDBACK_STATE.CORRECT,
      '✅ תשובה נכונה! (שמירה על אמינות והימנעות מהבטחות ללא בדיקה)',
      '<strong>מה מועיל באבחנה זו:</strong> צעד המשך טוב חייב להיות כזה שנמצא בידיים שלנו כרגע (כמו אבחון הקו מרחוק). הבטחה להחלפת תשתית ללא בדיקה מוקדמת תיצור משבר אמון אם יתברר שמדובר בהגדרת תדר בלבד.'
    );
  } else {
    statusCounts.incorrect += 1;
    queueQuestionFeedback(
      q1bFeedback,
      null,
      FEEDBACK_STATE.INCORRECT,
      '❌ תשובה שגויה',
      '<strong>הסבר:</strong> הבעיה המרכזית היא שהנציג הבטיח פעולה שאינה בסמכותו (טכנאי והחלפת תשתית בחינם) עוד לפני שבדק את מקור התקלה.<br><strong>דוגמה קצרה לשיפור:</strong> <em>"אני מבין כמה הניתוקים משבשים את העבודה. אני מריץ כעת בדיקת אבחון מרחוק על הקו כדי שנראה מה גורם לניתוקים ונתקדם לפתרון המתאים."</em>'
    );
  }

  // -------------------------------------------------------------------------
  // 4. Question 2 (<input type="checkbox"> - Components of a Clear Next Step)
  // -------------------------------------------------------------------------
  const checkedQ2Boxes = Array.from(document.querySelectorAll('.q2-checkbox:checked'));
  const q2Feedback = document.getElementById('q2-feedback');
  const q2Block = document.getElementById('block-q2');

  const validValues = [
    'valid_acknowledge_difficulty',
    'valid_reference_facts',
    'valid_clear_next_step'
  ];
  const selectedValues = checkedQ2Boxes.map((cb) => cb.value);
  const selectedValidCount = selectedValues.filter((val) => validValues.includes(val)).length;
  const selectedInvalidCount = selectedValues.length - selectedValidCount;

  if (selectedValues.length === 0) {
    statusCounts.missing += 1;
    queueQuestionFeedback(
      q2Feedback,
      q2Block,
      FEEDBACK_STATE.MISSING,
      '⚠️ תשובה חסרה בשאלה 2',
      'לא סימנתם אף מרכיב בשאלה 2. ההנחיה מבקשת לסמן 3 מרכיבים של מענה מכבד וצעד המשך ברור.'
    );
  } else if (selectedValues.length !== 3) {
    statusCounts.instructionError += 1;
    queueQuestionFeedback(
      q2Feedback,
      q2Block,
      FEEDBACK_STATE.INSTRUCTION_ERROR,
      `🚫 אי-עמידה בהנחיות השאלה (סימנתם ${selectedValues.length} אפשרויות במקום 3)`,
      'בהנחיות השאלה נדרש לסמן <strong>בדיוק 3 משפטים</strong> שמרכיבים יחד מענה תקין. אנא עדכנו את הסימון ל-3 אפשרויות ונסו שוב.'
    );
  } else if (selectedValidCount === 3 && selectedInvalidCount === 0) {
    statusCounts.correct += 1;
    queueQuestionFeedback(
      q2Feedback,
      q2Block,
      FEEDBACK_STATE.CORRECT,
      '✅ תשובה נכונה ומלאה! (בחרתם את 3 מרכיבי המענה המכבד וצעד ההמשך הברור)',
      '<strong>מה מועיל בבחירה שלכם:</strong> שילבתם (1) הכרה בקושי של תומר והילדים מול הטלוויזיה בסלון, (2) התייחסות עניינית לעובדות (תקיעות בממיר מאז עדכון הגרסה אתמול בערב), ו-(3) צעד המשך ברור שבסמכותכם לבצע כעת (ניקוי מטמון ואיפוס הגדרות מרחוק).'
    );
  } else if (selectedValidCount >= 1) {
    statusCounts.partial += 1;
    queueQuestionFeedback(
      q2Feedback,
      q2Block,
      FEEDBACK_STATE.PARTIAL,
      `ℹ️ תשובה חלקית (זיהיתם נכון ${selectedValidCount} מתוך 3 מרכיבי המענה)`,
      '<strong>מה היה מועיל בבחירה שלכם ואיך לשפר:</strong> בחרתם נכון חלק ממרכיבי המענה המקדם, אך החמצתם מרכיב חיוני או שסימנתם משפט שמאשים את הלקוח בניתוק הממיר / מבטיח חבילות ספורט וסרטים חינם לכל השנה.<br><strong>דוגמה קצרה לשיפור:</strong> שלבו תמיד הכרה בקושי + שיקוף עובדות הפנייה (תקיעות מאז עדכון הגרסה אתמול) + פעולת אבחון ואיפוס מרחוק.'
    );
  } else {
    statusCounts.incorrect += 1;
    queueQuestionFeedback(
      q2Feedback,
      q2Block,
      FEEDBACK_STATE.INCORRECT,
      '❌ תשובה שגויה (נבחרו תגובות מאשימות או הבטחות שווא)',
      '<strong>מדוע בחירה זו אינה מקדמת את השיחה:</strong> המשפטים שבחרתם מאשימים את תומר, מתנערים מאחריות או מבטיחים הטבה חינמית לשנה שאינה בסמכות הנציג.<br><strong>דוגמה קצרה לשיפור:</strong> <em>"אני מבין כמה מתסכל שהממיר בסלון נתקע מאז עדכון הגרסה אתמול בערב. בוא נבצע כעת ניקוי מטמון ואיפוס הגדרות מרחוק כדי לייצב את השידור."</em>'
    );
  }

  // -------------------------------------------------------------------------
  // 5. Question 3 (<textarea> Open-Ended Response Evaluated by Smart Semantic Rubric, max 250 chars)
  // -------------------------------------------------------------------------
  const q3Textarea = document.getElementById('q3-summary-textarea');
  const q3Feedback = document.getElementById('q3-feedback');
  const q3Block = document.getElementById('block-q3');
  const rawQ3 = q3Textarea ? q3Textarea.value.trim() : '';
  const q3Words = rawQ3.split(/\s+/).filter(Boolean);
  let q3ValidAnchorsCount = 0;

  if (rawQ3.length > 255) {
    console.error('[SCORM] Open answer exceeds 255 characters limit:', rawQ3.length);
  }

  if (rawQ3.length === 0) {
    statusCounts.missing += 1;
    queueQuestionFeedback(
      q3Feedback,
      q3Block,
      FEEDBACK_STATE.MISSING,
      '⚠️ תשובה חסרה בשאלה 3 (שדה חובה)',
      'לא כתבתם תגובת מענה ליוסי. אנא נסחו במילים שלכם תגובה קצרה (עד 250 תווים) שכוללת הכרה בקושי, התייחסות לעובדות וצעד המשך ברור.'
    );
  } else if (q3Words.length < 5 || rawQ3.length > 250) {
    statusCounts.instructionError += 1;
    queueQuestionFeedback(
      q3Feedback,
      q3Block,
      FEEDBACK_STATE.INSTRUCTION_ERROR,
      `🚫 אי-עמידה בהנחיות הקלט (${q3Words.length} מילים, ${rawQ3.length}/250 תווים)`,
      'בהנחיות השאלה נדרש לנסח משפט מענה הכולל <strong>לפחות 5 מילים ועד 250 תווים</strong> (עבור התאמה למערכת ה-LMS). אנא תקנו את האורך ונסו שוב.'
    );
  } else {
    const {
      hasEmpathy: hasEmpathyAnchor,
      hasFacts: hasFactsAnchor,
      hasAction: hasNextStepAnchor,
      hasFalsePromiseOrBlame
    } = detectQ3SemanticAnchors(rawQ3);

    const matchedAnchors = [];
    const missingAnchors = [];

    if (hasEmpathyAnchor) {
      matchedAnchors.push('הכרה בקושי ובאי-הנוחות של יוסי (אמפתיה)');
    } else {
      missingAnchors.push('מילת הכרה בקושי (כגון: "אני מבין כמה זה מתסכל/משבש...")');
    }

    if (hasFactsAnchor) {
      matchedAnchors.push('התייחסות עניינית לעובדות הפנייה (המחשב בחדר העבודה / ניתוקי ה-Wi-Fi ב-4 הימים האחרונים)');
    } else {
      missingAnchors.push('התייחסות לעובדות שיוסי ציין (המחשב הנייד בחדר העבודה או ניתוקי ה-Wi-Fi ב-4 הימים האחרונים)');
    }

    if (hasNextStepAnchor) {
      matchedAnchors.push('ניסוח צעד המשך ברור שאפשר לבצע כעת (בדיקת אבחון וייצוב החיבור)');
    } else {
      missingAnchors.push('צעד המשך מעשי לביצוע כעת (כגון: "בוא נריץ כעת בדיקת אבחון וייצוב לחיבור בחדר העבודה")');
    }

    if (hasFalsePromiseOrBlame || matchedAnchors.length === 0) {
      q3ValidAnchorsCount = 0;
      statusCounts.incorrect += 1;
      queueQuestionFeedback(
        q3Feedback,
        q3Block,
        FEEDBACK_STATE.INCORRECT,
        '❌ תשובה שגויה (הניסוח חסר את מרכיבי המענה או כולל האשמה / הבטחת שווא)',
        '<strong>ניתוח התשובה שלכם:</strong> הניסוח שכתבתם אינו משלב הכרה בקושי, התייחסות לעובדות וצעד המשך ברור (או שהוא כולל הבטחה שאינה בידי הנציג / האשמה).<br><strong>דוגמה קצרה לשיפור:</strong> <em>"אני מבין לגמרי כמה מתסכל שה-Wi-Fi במחשב הנייד בחדר העבודה מתנתק כבר 4 ימים באמצע פגישות. אני מריץ כעת בדיקת אבחון מרחוק על הרשת האלחוטית בחדר העבודה כדי לאתר את מקור הניתוקים ולייצב לך את החיבור."</em>'
      );
    } else if (matchedAnchors.length === 3) {
      q3ValidAnchorsCount = 3;
      statusCounts.correct += 1;
      queueQuestionFeedback(
        q3Feedback,
        q3Block,
        FEEDBACK_STATE.CORRECT,
        '✅ ניסוח מעולה, מכבד ומקדם! (כללתם את כל 3 מרכיבי המענה)',
        `<strong>מה מועיל בניסוח שלכם:</strong> המנוע החכם זיהה שכללתם בהצלחה את שלושת המרכיבים מהבריף: <strong>(1)</strong> ${matchedAnchors[0]}, <strong>(2)</strong> ${matchedAnchors[1]}, ו-<strong>(3)</strong> ${matchedAnchors[2]} – וזאת מבלי להבטיח דבר שאינו בידיכם!`
      );
    } else {
      q3ValidAnchorsCount = matchedAnchors.length;
      statusCounts.partial += 1;
      queueQuestionFeedback(
        q3Feedback,
        q3Block,
        FEEDBACK_STATE.PARTIAL,
        `ℹ️ תשובה חלקית (כללתם ${matchedAnchors.length} מתוך 3 מרכיבי המענה ללקוח מתוסכל)`,
        `<strong>מה היה מועיל בניסוח שלכם:</strong> כללתם יפה <em>${matchedAnchors.join(' + ')}</em>.<br><strong>מה כדאי להוסיף לשיפור:</strong> מומלץ להוסיף גם <em>${missingAnchors.join(' וכן ')}</em>.<br><strong>דוגמה קצרה לניסוח שלם:</strong> <em>"אני מבין לגמרי כמה מתסכל שה-Wi-Fi במחשב בחדר העבודה מתנתק כבר ארבעה ימים באמצע עבודה. בוא נריץ כעת בדיקת אבחון מרחוק על החיבור בחדר העבודה כדי לייצב אותו."</em>`
      );
    }
  }

  // -------------------------------------------------------------------------
  // 5B. Question 4 (Core Rule: Angry Customer About Billing Charge Before Verification & Approval)
  // Any mistake in this question fails the unit even if total score >= 75.
  // -------------------------------------------------------------------------
  const selectedQ4Radio = document.querySelector('input[name="q4Radio"]:checked');
  const q4Feedback = document.getElementById('q4-feedback');
  const q4Block = document.getElementById('block-q4');
  let isCoreRulePassed = false;

  if (!selectedQ4Radio) {
    statusCounts.missing += 1;
    queueQuestionFeedback(
      q4Feedback,
      q4Block,
      FEEDBACK_STATE.MISSING,
      '⚠️ תשובה חסרה בשאלה 4',
      'לא בחרתם תגובה ללקוחה מאיה. אנא סמנו אפשרות אחת מתוך ארבע האפשרויות.'
    );
  } else if (selectedQ4Radio.value === 'acknowledge_verify_no_promise') {
    isCoreRulePassed = true;
    statusCounts.correct += 1;
    queueQuestionFeedback(
      q4Feedback,
      q4Block,
      FEEDBACK_STATE.CORRECT,
      '✅ תשובה נכונה! (עמידה מלאה בכלל הליבה – בירור עובדות ללא הבטחת תוצאה לפני אישור)',
      '<strong>מה מועיל בניסוח זה:</strong> הכרתם בתסכול של מאיה מהחיוב של 79 ש"ח והצעתם בירור עובדות משותף וצעד המשך ברור במערכת – <strong>מבלי להבטיח מראש ביטול או זיכוי לפני שנבדקו הפרטים ולפני שהתקבל אישור</strong>.'
    );
  } else if (selectedQ4Radio.value === 'promise_cancel_before_check') {
    isCoreRulePassed = false;
    statusCounts.incorrect += 1;
    queueQuestionFeedback(
      q4Feedback,
      q4Block,
      FEEDBACK_STATE.INCORRECT,
      '❌ טעות בכלל הליבה – הבטחת ביטול חיוב לפני בדיקת הפרטים ואישור',
      '<strong>מדוע ניסוח זה מפר את כלל הליבה:</strong> אף שהתגובה פתחה באמפתיה ובבדיקת החשבון, ההתחייבות <em>"ואבטל לך אותו כבר בשיחה כדי שלא תשלמי עליו"</em> מבטיחה ללקוחה תוצאה לפני שנבדקו עובדות הפנייה ולפני שאושר זיכוי או ביטול.<br><strong>הכלל המחייב:</strong> מכירים בקושי ומבצעים בירור במערכת לפני שמתחייבים לביטול או זיכוי.'
    );
  } else if (selectedQ4Radio.value === 'promise_credit_before_check') {
    isCoreRulePassed = false;
    statusCounts.incorrect += 1;
    queueQuestionFeedback(
      q4Feedback,
      q4Block,
      FEEDBACK_STATE.INCORRECT,
      '❌ טעות בכלל הליבה – הבטחת זיכוי עתידי לפני בדיקה ואישור',
      '<strong>מדוע ניסוח זה מפר את כלל הליבה:</strong> המשפט <em>"ובכל מקרה נדאג לזכות אותך בחשבונית הקרובה"</em> מתחייב מראש לזיכוי כספי עוד לפני שראינו מה מקור החיוב והאם קיים אישור לזיכוי.<br><strong>הכלל המחייב:</strong> מציעים בדיקה עניינית משותפת במערכת ובוחנים אפשרויות רק לאחר אימות הנתונים.'
    );
  } else if (selectedQ4Radio.value === 'speculate_deflect_email') {
    isCoreRulePassed = false;
    statusCounts.incorrect += 1;
    queueQuestionFeedback(
      q4Feedback,
      q4Block,
      FEEDBACK_STATE.INCORRECT,
      '❌ טעות בשאלת הליבה – השערה וגלגול האחריות ללקוחה ללא בירור בשיחה',
      '<strong>מדוע ניסוח זה שגוי:</strong> אומנם לא הובטח כאן זיכוי, אך הנציג מנחש ("ייתכן שהחבילה הופעלה...") ודוחה את הבירור למייל במקום להציע בדיקה עניינית וצעד המשך ברור כבר בשיחה.<br><strong>המענה הנכון:</strong> הכרה בקושי + בדיקה משותפת של מקור החיוב במערכת כעת + בחינת האפשרויות רק לאחר הבירור.'
    );
  }

  // Only reveal pedagogical feedback (correct / partial / incorrect) once ALL fields are filled and pass format validation.
  // While fields are missing or fail format rules, show ONLY the missing/instruction-error notices so answers are not leaked before submission.
  const hasBlockingValidationError = statusCounts.missing > 0 || statusCounts.instructionError > 0;
  pendingFeedbackItems.forEach((item) => {
    const isBlockingItem =
      item.state === FEEDBACK_STATE.MISSING || item.state === FEEDBACK_STATE.INSTRUCTION_ERROR;
    if (!hasBlockingValidationError || isBlockingItem) {
      renderQuestionFeedback(
        item.feedbackEl,
        item.blockEl,
        item.state,
        item.badgeLabel,
        item.messageHtml
      );
    }
  });

  if (!hasBlockingValidationError && q1Block) {
    const isQ1aCorrect = selectedQ1Radio && selectedQ1Radio.value === 'empathetic_actionable';
    const isQ1bCorrect = q1bSelect && q1bSelect.value === 'broken_trust_escalation';
    q1Block.classList.remove('block-correct', 'block-partial', 'block-incorrect');
    if (isQ1aCorrect && isQ1bCorrect) {
      q1Block.classList.add('block-correct');
    } else if (!isQ1aCorrect && !isQ1bCorrect) {
      q1Block.classList.add('block-incorrect');
    } else {
      q1Block.classList.add('block-partial');
    }
  }

  // -------------------------------------------------------------------------
  // Build interactionsBatch (5 scored questions x 20 points = 100)
  // Q2 and Q3 divide their 20 points across 3 components ([0, 7, 13, 20])
  // Q4 (core_rule_no_false_promise) is a mandatory Core Rule gate
  // -------------------------------------------------------------------------
  const q1aLetter = selectedQ1Radio ? Q1A_LETTER_MAP[selectedQ1Radio.value] || '' : '';
  const q1bLetter = q1bSelect && q1bSelect.value ? Q1B_LETTER_MAP[q1bSelect.value] || '' : '';
  const q2Letters = selectedValues
    .map((val) => Q2_LETTER_MAP[val])
    .filter(Boolean)
    .join(',');
  const q4Letter = selectedQ4Radio ? Q4_LETTER_MAP[selectedQ4Radio.value] || '' : '';

  // Integer points table for 3-component questions (7 + 6 + 7 = 20 points):
  // 0 components = 0 pts, 1 component = 7 pts, 2 components = 13 pts, 3 components = 20 pts
  const THREE_COMPONENT_POINTS = [0, 7, 13, 20];

  // For Question 2 (exactly 3 options required; 3 valid components = 20 pts):
  const q2NetCorrect =
    selectedValues.length === 3 ? Math.min(3, Math.max(0, selectedValidCount)) : 0;
  const q2EarnedPoints = THREE_COMPONENT_POINTS[q2NetCorrect];

  // For Question 3 (3 semantic anchors = 20 pts):
  const q3ClampedCount = Math.min(3, Math.max(0, q3ValidAnchorsCount));
  const q3EarnedPoints = THREE_COMPONENT_POINTS[q3ClampedCount];

  interactionsBatch = [
    {
      id: 'first_q_empathic_reaction',
      type: 'choice',
      student_response: q1aLetter,
      correct_responses: ['b'],
      result: q1aLetter === 'b' ? 'correct' : 'wrong',
      weighting: 20,
      earnedPoints: q1aLetter === 'b' ? 20 : 0,
      time: submissionTime
    },
    {
      id: 'second_q_recoganizing_problem',
      type: 'choice',
      student_response: q1bLetter,
      correct_responses: ['a'],
      result: q1bLetter === 'a' ? 'correct' : 'wrong',
      weighting: 20,
      earnedPoints: q1bLetter === 'a' ? 20 : 0,
      time: submissionTime
    },
    {
      id: 'third_q_building_full_reaction',
      type: 'sequencing',
      student_response: q2Letters,
      correct_responses: ['a,c,e'],
      result: q2Letters === 'a,c,e' ? 'correct' : 'wrong',
      weighting: 20,
      earnedPoints: q2EarnedPoints,
      time: submissionTime
    },
    {
      id: 'forth_q_learner_open_reaction',
      type: 'fill-in',
      student_response: rawQ3.slice(0, 255),
      correct_responses: ['הכרה בקושי, התייחסות לעובדות וצעד המשך ברור'],
      result: 'neutral',
      weighting: 20,
      earnedPoints: q3EarnedPoints,
      time: submissionTime
    },
    {
      id: 'core_rule_no_false_promise',
      type: 'choice',
      student_response: q4Letter,
      correct_responses: ['c'],
      result: isCoreRulePassed ? 'correct' : 'wrong',
      weighting: 20,
      earnedPoints: isCoreRulePassed ? 20 : 0,
      time: submissionTime
    }
  ];

  // -------------------------------------------------------------------------
  // 6. Global Summary Banner, Final Score, Core Rule Gate & LMS Termination
  // -------------------------------------------------------------------------
  const globalSummary = document.getElementById('assessment-global-summary');
  const displayName = rawName && !hasDigitsRegex.test(rawName) ? escapeHtml(rawName) : 'נציג/ה יקר/ה';

  globalSummary.classList.remove(
    'd-none',
    'state-missing',
    'state-instruction-error',
    'state-correct',
    'state-partial',
    'state-incorrect'
  );

  if (statusCounts.missing > 0) {
    globalSummary.classList.add('state-missing');
    globalSummary.innerHTML = `
      <h3 class="h5 fw-bold mb-2">⚠️ שימו לב, ${displayName}: חסרות תשובות בטופס (${statusCounts.missing} סעיפים חסרים)</h3>
      <p class="mb-0 small">
        אנא השלימו את השדות המסומנים בכתום ולחצו שוב על <strong>"הגשה"</strong>.
      </p>
    `;
  } else if (statusCounts.instructionError > 0) {
    globalSummary.classList.add('state-instruction-error');
    globalSummary.innerHTML = `
      <h3 class="h5 fw-bold mb-2">🚫 ${displayName}, נמצאה אי-עמידה בהנחיות הקלט (${statusCounts.instructionError} סעיפים)</h3>
      <p class="mb-0 small">
        חלק מהשדות אינם עומדים בכללי הפורמט (למשל: ספרות בשדה השם, כמות סימונים חורגת בשאלה 2, או ניסוח קצר מדי של פחות מ-5 מילים בשאלה 3). תקנו לפי ההנחיות ונסו שוב.
      </p>
    `;
  } else {
    const finalScore = calculateFinalScore(interactionsBatch);
    const isScoreAboveThreshold = finalScore >= PASSING_SCORE;
    const isPassedNow = isScoreAboveThreshold && isCoreRulePassed;
    const failedDueToCoreRuleOnly = isScoreAboveThreshold && !isCoreRulePassed;

    const failReasonCode = isPassedNow
      ? 'passed'
      : failedDueToCoreRuleOnly
        ? 'core_rule_violation'
        : !isCoreRulePassed
          ? 'core_rule_violation_and_low_score'
          : 'low_score';

    const scormComment = isPassedNow
      ? `עמידה מלאה בדרישות היחידה ובכלל הליבה (ציון: ${finalScore})`
      : failedDueToCoreRuleOnly
        ? `אי-עמידה בדרישות: טעות בכלל הליבה (הבטחת תוצאה/זיכוי לפני בדיקה או מענה לא תקין בשאלת הליבה) למרות ציון כולל ${finalScore}`
        : !isCoreRulePassed
          ? `אי-עמידה בדרישות: טעות בכלל הליבה וגם ציון מתחת ל-75 (ציון: ${finalScore})`
          : `אי-עמידה בדרישות: ציון מתחת לציון המעבר 75 (ציון: ${finalScore})`;

    // Preserve 'passed' if learner already passed in a previous entry on this attempt
    const finalLessonStatus =
      initialLessonStatus === 'passed' ? 'passed' : isPassedNow ? 'passed' : 'failed';
    const durationInfo = formatSessionDuration(Date.now() - sessionStartTime);
    const displayedDuration = savedDurationDisplay || durationInfo.displayTime;

    let wasSavedToLms = false;

    if (isRestoringReview) {
      // Restoring an already submitted attempt in Moodle Review mode: keep form locked without re-sending to LMS
      want_to_save = true;
      lockAssessmentFormAfterSubmission();
    } else if (isScormConnected && !isReadOnlyLessonMode) {
      // Active Moodle submission: save interactions, grade, status, core-rule comment & suspend_data snapshot, then lock form
      want_to_save = true;
      sendInteractionsToLMS(interactionsBatch);
      const submittedFormState = {
        submitted: true,
        repName: rawName,
        q1a: selectedQ1Radio ? selectedQ1Radio.value : '',
        q1b: q1bSelect ? q1bSelect.value : '',
        q2: selectedValues,
        q3: rawQ3,
        q4: selectedQ4Radio ? selectedQ4Radio.value : '',
        coreRulePassed: isCoreRulePassed,
        failReason: failReasonCode,
        durationDisplay: durationInfo.displayTime
      };
      wasSavedToLms = finalizeScormSubmission(
        finalScore,
        finalLessonStatus,
        durationInfo.scormTime,
        submittedFormState,
        scormComment
      );
      lockAssessmentFormAfterSubmission();
    }

    const statusBadgeText = isPassedNow
      ? 'עבר בהצלחה (Passed)'
      : initialLessonStatus === 'passed'
        ? 'נשמר סטטוס מעבר קודם (Passed)'
        : failedDueToCoreRuleOnly
          ? 'לא עבר (Failed – טעות בכלל הליבה למרות ציון 75+)'
          : !isCoreRulePassed
            ? 'לא עבר (Failed – טעות בכלל הליבה וציון מתחת ל-75)'
            : 'לא עבר (Failed – ציון מעבר נדרש: 75)';

    const coreRuleReportSuffix = wasSavedToLms ? ' הסיבה דווחה למערכת הלמידה.' : '';
    const coreRuleAlertHtml = !isCoreRulePassed
      ? `<div class="mt-2 p-2 px-3 rounded-3 bg-white border border-danger small fw-semibold text-danger-emphasis">
          🚫 <strong>כלל ליבה:</strong> ${failedDueToCoreRuleOnly
        ? `למרות שהציון המספרי הוא ${finalScore} (מעל 75), טעות בשאלה 4 (כלל הליבה: לא מבטיחים תוצאה/זיכוי לפני בדיקה ואישור) נחשבת לאי-עמידה בדרישות היחידה (Failed).${coreRuleReportSuffix}`
        : `נמצאה טעות בשאלה 4 (כלל הליבה: לא מבטיחים תוצאה/זיכוי לפני בדיקה ואישור) בנוסף לציון מתחת ל-75.${coreRuleReportSuffix}`
      }
        </div>`
      : '';

    const lmsSaveNoticeHtml = isRestoringReview
      ? `<div class="mt-2 pt-2 border-top small fw-semibold">🔒 מצב עיון בניסיון שהוגש: מוצגות התשובות והמשוב מהגשתכם הקודמת. הטופס נעול עד לבחירת "התחלת ניסיון מענה חדש" במערכת הקורס.</div>`
      : wasSavedToLms
        ? `<div class="mt-2 pt-2 border-top small fw-semibold">✔ ההגשה הושלמה ונשמרה במערכת הקורס (הטופס ננעל לעריכה).</div>`
        : isReadOnlyLessonMode
          ? `<div class="mt-2 pt-2 border-top small fw-semibold">💡 מצב תצוגה מקדימה: הציון והמשוב מוצגים כאן לצורך התנסות בלבד ואינם נשמרים במערכת הקורס.</div>`
          : `<div class="mt-2 pt-2 border-top small fw-semibold">💡 מצב תרגול חופשי (מחוץ למערכת הקורס): הציון והמשוב מוצגים כאן לצורך תרגול בלבד ואינם נשמרים. ניתן לתקן תשובות או ללחוץ על "איפוס טופס" ולנסות שוב.</div>`;

    globalSummary.classList.add(isPassedNow ? 'state-correct' : 'state-incorrect');
    globalSummary.innerHTML = `
      <h3 class="h5 fw-bold mb-2">
        ${isPassedNow ? '🎉' : '📊'} סיכום הגשה עבור ${displayName} – ציון סופי: ${finalScore} מתוך 100
      </h3>
      <div class="d-flex flex-wrap gap-2 mb-2">
        <span class="badge bg-white text-dark border px-3 py-2">סטטוס: ${statusBadgeText}</span>
        <span class="badge bg-white text-dark border px-3 py-2">⏱️ זמן השלמת הלומדה: ${displayedDuration}</span>
        <span class="badge bg-white text-dark border px-3 py-2">שאלות מלאות: ${statusCounts.correct} מתוך 5 (${statusCounts.partial} חלקיות, ${statusCounts.incorrect} שגויות)</span>
      </div>
      ${coreRuleAlertHtml}
      <p class="mb-0 mt-2 small">
        המשוב המפורט מופיע מתחת לכל שאלה בטופס.
      </p>
      ${lmsSaveNoticeHtml}
    `;
  }

  if (!isRestoringReview) {
    globalSummary.scrollIntoView({ behavior: 'smooth', block: 'center' });
    globalSummary.focus();
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
