/**
 * FLIXO - C2C Escrow & Manual Dispute Reviewing System
 * Interactive Simulator Application Logic (v6 - Full Customizations)
 */

// Escapes user-supplied text before it is interpolated into innerHTML, to prevent stored XSS
// via chat messages / product proposals (e.g. <img onerror=...> in a message or product name).
function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

// Build a quoted JavaScript argument inside a double-quoted HTML attribute.
// JSON escaping protects the string literal; HTML escaping protects the tag.
function inlineJsArgument(value) {
    return escapeHtml(JSON.stringify(String(value)));
}

function safeChatImageSource(value) {
    return typeof value === 'string' && /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(value) ? value : '';
}

// Paste your Firebase Credentials here:
const firebaseConfig = {
  apiKey: "AIzaSyDQSm4FPvRiRdDLk6l6VvyOwvsbrOUefSQ",
  authDomain: "project-flixo-app.firebaseapp.com",
  projectId: "project-flixo-app",
  storageBucket: "project-flixo-app.firebasestorage.app",
  messagingSenderId: "445690741298",
  appId: "1:445690741298:web:b36d997ef086577579322b",
  measurementId: "G-9KXCJL2XXK"
};

// Check if Firebase credentials are provided
let isFirebaseEnabled = false;
let db = null;
let auth = null;
let recaptchaVerifier = null;
let confirmationResult = null;

if (typeof firebase !== 'undefined' && firebaseConfig.projectId && firebaseConfig.apiKey) {
    try {
        firebase.initializeApp(firebaseConfig);
        db = firebase.firestore();
        auth = firebase.auth();
        isFirebaseEnabled = true;
        console.log("✓ FLIXO: Firebase Connected (Firestore + Phone Auth).");
    } catch (err) {
        console.error("❌ FLIXO: Firebase initialization failed:", err);
    }
} else {
    console.log("ℹ FLIXO: Running in Local Simulator Mode.");
}

// Theme handling
function updateThemeIcons(isDark) {
    const appIcon = document.querySelector('#theme-toggle-btn i');
    const loginIcon = document.getElementById('login-theme-icon');
    const iconClass = isDark ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
    if (appIcon) appIcon.className = iconClass;
    if (loginIcon) loginIcon.className = iconClass;
}

function initTheme() {
    const savedTheme = localStorage.getItem('flixo_theme');
    const isDark = savedTheme === 'dark';
    if (isDark) {
        document.body.classList.add('dark-mode');
    }
    updateThemeIcons(isDark);
}

function toggleTheme() {
    document.body.classList.toggle('dark-mode');
    const isDark = document.body.classList.contains('dark-mode');
    localStorage.setItem('flixo_theme', isDark ? 'dark' : 'light');
    updateThemeIcons(isDark);
}
initTheme();

// Local State Store
let state = {
    // Session State
    loginStep: 'phone',
    loggedInUser: null,
    otpCode: '',
    activeTab: 'dashboard',
    
    // Search State
    searchQuery: '',
    searchResult: null,
    
    // Active Room State
    rooms: [],
    activeRoomId: null,
    activeRoomMessages: [],
    
    // Deal management
    pinnedRooms: [],
    archivedRooms: [],
    closedRooms: [],
    deletedRooms: [],
    archivedDisputes: [],
    adminDisputesLoadState: 'ready',
    showArchivedDisputes: false,
    showArchived: false,
    notifTimestamps: {},
    
    // Admin queues
    kycQueue: [],
    disputes: [],
    activeDisputeId: null,
    adminDisputeMessages: [],
    
    // KYC evidence is temporary memory in kyc.js.
};

// Base64 upload cache for dispute
let disputeEvidenceBase64 = null;
// Spec 1.3.1.9 / 1.3.1.10: mandatory condition-photo evidence, attached once
// per deal before shipping (seller) and before confirming receipt (buyer).
let sellerShipEvidenceBase64 = null;
let buyerReceiptEvidenceBase64 = null;

// Database of Master Users in System (Formatted as XXX-XXX ID)
const MOCK_USERS = [
    // Admin Master Account
    {
        id: '000-001',
        name: 'FLIXO Administrator',
        phone: '0830158022',
        kycStatus: 'verified',
        avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=admin'
    }
];

// Mock Photos for uploads
const MOCK_PHOTOS = {




    
    product: {
        game: '🎮',
        gadget: '📱',
        shirt: '👕'
    },
    evidence: {
        'broken-gadget': 'https://images.unsplash.com/photo-1512941937669-90a1b58e7e9c?w=400&auto=format&fit=crop&q=60',
        'empty-box': 'https://images.unsplash.com/photo-1595079676339-1534801ad6cf?w=400&auto=format&fit=crop&q=60',
        'chat-block': 'https://images.unsplash.com/photo-1579546929518-9e396f3cc809?w=400&auto=format&fit=crop&q=60'
    }
};

// Real-time Database Unsubscribe Listeners
let activeUnsubscribers = {
    rooms: null,
    messages: null,
    kyc: null,
    disputes: null,
    session: null,
    users: null
};
// Spec 1.3.4.1: real-time online-user count for the admin dashboard.
let presenceHeartbeatInterval = null;
let adminOnlineCountInterval = null;
let state_allUsersPresence = [];
const ONLINE_THRESHOLD_MS = 3 * 60 * 1000; // a user with no heartbeat in 3 min counts as offline

function generateSessionId() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

// Spec 1.3.4.1: writes a "last active" heartbeat every 60s while a user is
// logged in, so the admin dashboard can count genuinely-online users instead
// of showing a static placeholder.
function startPresenceHeartbeat() {
    if (presenceHeartbeatInterval) clearInterval(presenceHeartbeatInterval);
    if (!isFirebaseEnabled || !db || !state.loggedInUser) return;
    const beat = () => {
        if (!state.loggedInUser) return;
        db.collection('users').doc(state.loggedInUser.id).update({ lastActiveAt: Date.now() }).catch(() => {});
    };
    beat();
    presenceHeartbeatInterval = setInterval(beat, 60 * 1000);
}
function stopPresenceHeartbeat() {
    if (presenceHeartbeatInterval) { clearInterval(presenceHeartbeatInterval); presenceHeartbeatInterval = null; }
}

function computeOnlineUserCount() {
    const now = Date.now();
    return state_allUsersPresence.filter(u => u.lastActiveAt && (now - u.lastActiveAt) < ONLINE_THRESHOLD_MS).length;
}
function updateOnlineUserCountDisplay() {
    const statUsers = document.getElementById('admin-stat-users');
    if (statUsers && isFirebaseEnabled) statUsers.innerText = `${computeOnlineUserCount()} คน (ออนไลน์)`;
}

function handleFirebaseAuthState(user) {
    if (user && !user.isAnonymous && (user.email || user.phoneNumber)) {
        handleUserSessionInit(user.email || user.phoneNumber.replace(/^\+66/, '0'), user.displayName, user.photoURL);
        return;
    }
    if (state.loggedInUser || state.loginStep === 'app') {
        localStorage.removeItem('flixo_saved_session');
        resetSessionState();
    } else {
        sessionInitUid = null;
        document.getElementById('login-container').style.display = 'flex';
    }
}

// Initial Setup
window.addEventListener('DOMContentLoaded', () => {
    setupOtpAutofocus();
    setupIdInputMask();
    
    // Check for saved session to auto-login
    try {
        const savedSession = localStorage.getItem('flixo_saved_session');
        if (savedSession && !isFirebaseEnabled) {
            document.getElementById('login-container').style.display = 'none'; // Prevent flash
            const data = JSON.parse(savedSession);
            handleUserSessionInit(data.identifier, data.displayName, data.photoURL);
        } else if (isFirebaseEnabled && typeof auth !== 'undefined' && auth) {
            auth.onAuthStateChanged(handleFirebaseAuthState);
        }
    } catch(e) { console.error("Auto login error:", e); }

    // Update Firebase connection indicators
    updateFirebaseStatusBadge();
    
    // Auto scroll chat list
    const msgContainer = document.getElementById('active-chat-messages');
    if (msgContainer) {
        msgContainer.addEventListener('DOMSubtreeModified', () => {
            msgContainer.scrollTop = msgContainer.scrollHeight;
        });
    }

    // Live word count for proposal description
    document.addEventListener('input', function(e) {
        if (e.target && e.target.id === 'prop-desc') {
            updateWordCount();
        }
    });
});

function updateFirebaseStatusBadge() {
    const badge = document.getElementById('firebase-status-badge');
    const banner = document.getElementById('firebase-setup-banner');
    
    if (isFirebaseEnabled) {
        badge.className = 'badge badge-outline status-green';
        badge.innerHTML = '<i class="fa-solid fa-cloud text-green"></i> Real-time Firebase Connected';
        if (banner) banner.style.display = 'none';
    } else {
        badge.className = 'badge badge-outline';
        badge.innerHTML = '<i class="fa-solid fa-cloud-slash text-coral"></i> Local Sim Mode';
        if (banner) banner.style.display = 'flex';
    }
}

function setupOtpAutofocus() {
    const digits = document.querySelectorAll('.otp-digit');
    digits.forEach((digit, index) => {
        digit.addEventListener('input', (e) => {
            if (digit.value.length === 1 && index < digits.length - 1) {
                digits[index + 1].focus();
            }
        });
        digit.addEventListener('keydown', (e) => {
            if (e.key === 'Backspace' && digit.value.length === 0 && index > 0) {
                digits[index - 1].focus();
            }
        });
    });
}

function setupIdInputMask() {
    const input = document.getElementById('search-user-id');
    if (!input) return;
    input.addEventListener('input', () => {
        const digits = input.value.replace(/\D/g, '').slice(0, 10);
        input.value = digits.length > 6 ? digits
            : digits.length > 3 ? `${digits.slice(0, 3)}-${digits.slice(3)}` : digits;
        searchUserRequest++;
        state.searchResult = null;
        document.getElementById('search-result-card').style.display = 'none';
        setSearchUserStatus('กดค้นหาเพื่อเลือกคู่ค้าตามข้อมูลที่กรอก');
        const button = document.querySelector('.search-input-wrapper button');
        if (button) { button.disabled = false; button.textContent = 'ค้นหา'; }
    });
}

function getFormattedTime() {
    return new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
}

function handleLoginKeypress(event, step) {
    if (event.key === 'Enter') {
        if (step === 'phone') requestOtp();
        else if (step === 'otp') verifyOtp();
    }
}

function handleDealChatKeypress(event) {
    if (event.key === 'Enter') {
        sendDealMessage();
    }
}

// SMS notification gate
function triggerSmsNotification(code) {
    const div = document.getElementById('sms-notification');
    document.getElementById('sms-otp-code').innerText = code;
    div.style.display = 'block';
    
    div.classList.remove('sms-bounce');
    void div.offsetWidth;
    div.classList.add('sms-bounce');
}

function closeSmsNotification() {
    document.getElementById('sms-notification').style.display = 'none';
}

function showToast(message, type = 'success') {
    const existing = document.getElementById('flixo-toast');
    if (existing) existing.remove();
    
    const toast = document.createElement('div');
    toast.id = 'flixo-toast';
    toast.innerText = message;
    toast.style.cssText = `
        position: fixed; bottom: 30px; left: 50%; transform: translateX(-50%);
        background: ${type === 'success' ? 'rgba(34,197,94,0.92)' : 'rgba(239,68,68,0.92)'};
        color: #fff; padding: 14px 28px; border-radius: 50px;
        font-family: 'Outfit', sans-serif; font-size: 15px; font-weight: 600;
        box-shadow: 0 8px 32px rgba(0,0,0,0.35); z-index: 9999;
        backdrop-filter: blur(12px); transition: opacity 0.4s ease;
        white-space: nowrap;
    `;
    document.body.appendChild(toast);
    setTimeout(() => { toast.style.opacity = '0'; }, 2500);
    setTimeout(() => { toast.remove(); }, 3000);
}


/* ==========================================================================
   i18n MULTI-LANGUAGE SYSTEM (TH / EN)
   ========================================================================== */
let currentAppLang = 'th';

const i18nDict = {
    th: {
        welcomeHeader: "ยินดีต้อนรับ",
        welcomeSub: "เข้าสู่ระบบเพื่อใช้งาน Escrow",
        loginGoogle: "ดำเนินการต่อด้วย Google",
        loginFacebook: "ดำเนินการต่อด้วย Facebook",
        or: "หรือ",
        phonePlaceholder: "เบอร์โทรศัพท์ (เช่น 0891234567)",
        btnOtp: "รับรหัส OTP",
        otpLabel: "กรอกรหัสยืนยัน OTP (6 หลัก)",
        otpSentTo: "ส่งรหัสไปที่",
        btnVerifyOtp: "ยืนยันรหัส OTP",
        btnResendOtp: "ส่งรหัสอีกครั้ง",
        btnChangePhone: "เปลี่ยนเบอร์",
        pdpaAccept: "ข้าพเจ้ายอมรับ ",
        pdpaTerms: "ข้อตกลงการใช้งาน (Terms)",
        pdpaAnd: " และ ",
        pdpaPolicy: "นโยบายความเป็นส่วนตัว (PDPA)",
        pdpaOf: " ของ FLIXO",
        brandSub: "เว็บต้นแบบซื้อขาย C2C<br>การเงินและ AI ยังไม่เปิดใช้จริง",
        featEscrow: "บัญชีตัวกลาง Escrow",
        featAi: "ข้อพิพาทรอตรวจโดยผู้ดูแล",
        featKyc: "ยืนยันตัวตน e-KYC",
        navHome: "หน้าหลัก",
        navChat: "ห้องแชท",
        toastPdpa: "⚠️ กรุณากดติ๊กยอมรับข้อตกลงและนโยบาย PDPA ก่อนเข้าสู่ระบบ",
        
        // Dashboard Translations
        dashStart: "เริ่มต้นซื้อขาย ID ของคุณคือ",
        dashSearchBtn: "ค้นหา",
        searchPlaceholder: "ค้นหา ID เช่น 123-456",
        guideTitle: "<i class=\"fa-solid fa-rocket\"></i> วิธีการเริ่มต้นใช้งาน FLIXO",
        step1Title: "ค้นหา ID คู่สัญญา",
        step1Desc: "นำ ID อีกฝ่ายมากดค้นหา แล้วเลือกบทบาทผู้ซื้อหรือผู้ขาย",
        step2Title: "สร้างข้อเสนอในแชท",
        step2Desc: "ผู้ขายส่งรายละเอียดและราคา ผู้ซื้อดูข้อเสนอได้ ยังไม่รับเงินจริง",
        step3Title: "แจ้งข้อพิพาทเมื่อมีปัญหา",
        step3Desc: "ผู้ซื้อและผู้ขายแจ้งข้อพิพาทพร้อมหลักฐานได้ การโอนเงินจริงยังไม่เปิดใช้",
        selectRole: "เลือกบทบาทของคุณในดีลนี้:",
        roleBuyer: "ฉันคือผู้ซื้อ",
        roleBuyerDesc: "ดูข้อเสนอและแชทกับผู้ขาย",
        roleSeller: "ฉันคือผู้ขาย",
        roleSellerDesc: "ส่งใบเสนอราคา",
        profileInfoHead: "ข้อมูลส่วนตัว",
        kycUnverified: "ยังไม่ได้ยืนยันตัวตน",
        btnStartKyc: "เริ่มยืนยันตัวตน e-KYC",
        editBank: "แก้ไขบัญชี",
        dealsListTitle: "รายการดีลของคุณ",
        inputPlaceholder: "พิมพ์ข้อความเจรจา..."
    },
    en: {
        welcomeHeader: "Welcome to FLIXO",
        welcomeSub: "Sign in to access Escrow service",
        loginGoogle: "Continue with Google",
        loginFacebook: "Continue with Facebook",
        or: "OR",
        phonePlaceholder: "Phone number (e.g. 0891234567)",
        btnOtp: "Get OTP Code",
        otpLabel: "Enter 6-digit OTP verification code",
        otpSentTo: "Code sent to",
        btnVerifyOtp: "Verify OTP & Sign In",
        btnResendOtp: "Resend Code",
        btnChangePhone: "Change Number",
        pdpaAccept: "I accept FLIXO ",
        pdpaTerms: "Terms of Service",
        pdpaAnd: " and ",
        pdpaPolicy: "Privacy Policy (PDPA)",
        pdpaOf: "",
        brandSub: "C2C trading prototype<br>Payments and AI are not live",
        featEscrow: "Escrow Vault Account",
        featAi: "Manual Dispute Review",
        featKyc: "e-KYC Verification",
        navHome: "Dashboard",
        navChat: "Chat Rooms",
        toastPdpa: "⚠️ Please check to accept Terms & Privacy Policy (PDPA) before signing in",
        
        // Dashboard Translations
        dashStart: "Trading Portal - Your User ID:",
        dashSearchBtn: "Search",
        searchPlaceholder: "Search ID e.g. 123-456",
        guideTitle: "<i class=\"fa-solid fa-rocket\"></i> How to Get Started with FLIXO",
        step1Title: "Search Partner ID",
        step1Desc: "Enter partner ID to search, then select Buyer or Seller role",
        step2Title: "Create an Offer in Chat",
        step2Desc: "Seller sends a price proposal; real payments are unavailable",
        step3Title: "Report a Dispute",
        step3Desc: "Both parties can report a dispute; real payouts are unavailable",
        selectRole: "Select Your Role for This Deal:",
        roleBuyer: "I am the Buyer",
        roleBuyerDesc: "Review offers and chat with seller",
        roleSeller: "I am the Seller",
        roleSellerDesc: "Create price proposal",
        profileInfoHead: "Profile Information",
        kycUnverified: "Identity Unverified",
        btnStartKyc: "Start e-KYC Verification",
        editBank: "Edit Bank Account",
        dealsListTitle: "Your Deal List",
        inputPlaceholder: "Type your message..."
    }
};

function toggleAppLanguage() {
    const nextLang = currentAppLang === 'th' ? 'en' : 'th';
    setAppLanguage(nextLang);
}

function setAppLanguage(lang) {
    currentAppLang = lang;
    try { localStorage.setItem('flixo_lang', lang); } catch(e) {}
    
    const t = i18nDict[lang] || i18nDict.th;
    
    // Update minimal circle button labels
    const circleLabel = document.getElementById('lang-circle-label');
    const appCircleLabel = document.getElementById('app-lang-circle-label');
    const displayLabel = lang.toUpperCase();
    
    if (circleLabel) circleLabel.textContent = displayLabel;
    if (appCircleLabel) appCircleLabel.textContent = displayLabel;

    // Update Text Elements
    const setTxt = (id, text, isHtml = false) => {
        const el = document.getElementById(id);
        if (el) {
            if (isHtml) el.innerHTML = text;
            else el.textContent = text;
        }
    };

    setTxt('txt-welcome-header', t.welcomeHeader);
    setTxt('txt-welcome-sub', t.welcomeSub);
    setTxt('txt-login-google', t.loginGoogle);
    setTxt('txt-login-facebook', t.loginFacebook);
    setTxt('txt-or', t.or);
    setTxt('txt-btn-otp', t.btnOtp);
    setTxt('txt-otp-label', t.otpLabel);
    setTxt('txt-otp-sentto', t.otpSentTo);
    setTxt('txt-verify-btn', t.btnVerifyOtp);
    setTxt('txt-resend-otp', t.btnResendOtp);
    setTxt('txt-change-phone', t.btnChangePhone);
    setTxt('txt-pdpa-accept', t.pdpaAccept);
    setTxt('txt-pdpa-terms', t.pdpaTerms);
    setTxt('txt-pdpa-and', t.pdpaAnd);
    setTxt('txt-pdpa-policy', t.pdpaPolicy);
    setTxt('txt-pdpa-of', t.pdpaOf);
    setTxt('txt-brand-sub', t.brandSub, true);
    setTxt('txt-feat-escrow', t.featEscrow);
    setTxt('txt-feat-ai', t.featAi);
    setTxt('txt-feat-kyc', t.featKyc);
    setTxt('txt-nav-home', t.navHome);
    setTxt('txt-nav-chat', t.navChat);

    // Dashboard Elements
    setTxt('txt-dash-start', t.dashStart);
    setTxt('txt-dash-search-btn', t.dashSearchBtn);
    setTxt('txt-guide-title', t.guideTitle, true);
    setTxt('txt-step1-title', t.step1Title);
    setTxt('txt-step1-desc', t.step1Desc);
    setTxt('txt-step2-title', t.step2Title);
    setTxt('txt-step2-desc', t.step2Desc);
    setTxt('txt-step3-title', t.step3Title);
    setTxt('txt-step3-desc', t.step3Desc);
    setTxt('txt-select-role', t.selectRole);
    setTxt('txt-role-buyer', t.roleBuyer);
    setTxt('txt-role-buyer-desc', t.roleBuyerDesc);
    setTxt('txt-role-seller', t.roleSeller);
    setTxt('txt-role-seller-desc', t.roleSellerDesc);
    setTxt('txt-profile-info-head', t.profileInfoHead);
    setTxt('txt-kyc-unverified', t.kycUnverified);
    setTxt('txt-btn-start-kyc', t.btnStartKyc);
    setTxt('txt-edit-bank', t.editBank);
    setTxt('txt-deals-list-title', t.dealsListTitle);

    const inputPhone = document.getElementById('login-phone');
    if (inputPhone) inputPhone.placeholder = t.phonePlaceholder;

    const searchInput = document.getElementById('search-user-id');
    if (searchInput) searchInput.placeholder = t.searchPlaceholder;

    const chatInput = document.getElementById('active-chat-input');
    if (chatInput) chatInput.placeholder = t.inputPlaceholder;

    // Trigger UI re-render if user is logged in
    if (state.loggedInUser) {
        renderProfileKyc();
        renderDealsSidebar();
        renderDealChatWindow();
    }
}

function checkPdpaConsentState() {
    const chk = document.getElementById('chk-pdpa-consent');
    if (chk && !chk.checked) {
        const t = i18nDict[currentAppLang] || i18nDict.th;
        showToast(t.toastPdpa, 'error');
        const box = document.getElementById('pdpa-consent-box');
        if (box) {
            box.style.borderColor = '#ef4444';
            box.style.background = 'rgba(239, 68, 68, 0.08)';
            setTimeout(() => {
                box.style.borderColor = 'var(--border)';
                box.style.background = 'rgba(56, 189, 248, 0.04)';
            }, 2500);
        }
        return false;
    }
    return true;
}

// Blocks ticking the PDPA/Terms checkbox directly — checking it forces the user
// through the consent wizard first; only finishConsentWizard() is allowed to check it.
function handlePdpaCheckboxClick(event) {
    const chk = event.target;
    if (chk.checked) {
        event.preventDefault();
        chk.checked = false;
        openConsentWizard(1);
        return false;
    }
    toggleLoginButtonsState();
    return true;
}

function toggleLoginButtonsState() {
    const chk = document.getElementById('chk-pdpa-consent');
    const isChecked = chk && chk.checked;
    const box = document.getElementById('pdpa-consent-box');
    if (box) {
        box.style.borderColor = isChecked ? '#22c55e' : 'var(--border)';
        box.style.background = isChecked ? 'rgba(34, 197, 94, 0.06)' : 'rgba(56, 189, 248, 0.04)';
    }
}

function loginWithGoogle() {
    if (!checkPdpaConsentState()) return;
    console.log("Initiating Google Login via Firebase...");
    
    const btn = document.getElementById('btn-login-google');
    const originalHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span style="font-weight: 500;">กำลังเข้าสู่ระบบ Google...</span>';
        btn.disabled = true;
    }

    if (isFirebaseEnabled && auth) {
        const provider = new firebase.auth.GoogleAuthProvider();
        auth.signInWithPopup(provider)
            .then((result) => {
                const user = result.user;
                if (btn) { btn.innerHTML = originalHtml; btn.disabled = false; }
                showToast(`🟢 เข้าสู่ระบบ Google สำเร็จ! ยินดีต้อนรับคุณ ${user.displayName || user.email}`, 'success');
                handleUserSessionInit(user.email, user.displayName, user.photoURL);
            })
            .catch((err) => {
                if (btn) { btn.innerHTML = originalHtml; btn.disabled = false; }
                console.error("Google Sign-in error:", err);
                if (err.code === 'auth/popup-blocked') {
                    showToast('⚠️ เบราว์เซอร์ของคุณบล็อกหน้าต่าง Pop-up กรุณาอนุญาต Pop-up', 'error');
                } else if (err.code === 'auth/unauthorized-domain') {
                    showToast('⚠️ โดเมนนี้ยังไม่ได้ลงทะเบียนใน Firebase Console', 'error');
                } else {
                    showToast('⚠️ เกิดข้อผิดพลาดในการเข้าสู่ระบบด้วย Google', 'error');
                }
            });
    } else {
        if (btn) { btn.innerHTML = originalHtml; btn.disabled = false; }
        showToast('⚠️ ระบบเชื่อมต่อ Firebase Auth ยังไม่พร้อมใช้งาน', 'error');
    }
}

function checkLoginState() {
    if (typeof window.FB !== 'undefined' && window.FB) {
        window.FB.getLoginStatus(function(response) {
            statusChangeCallback(response);
        });
    }
}

function checkFacebookLoginState() {
    checkLoginState();
}

function statusChangeCallback(response) {
    if (response.status === 'connected') {
        console.log('✓ ผู้ใช้เข้าสู่ระบบ Facebook และอนุมัติแอปแล้ว');
        window.FB.api('/me', { fields: 'name, email, picture' }, function(profile) {
            if (profile && !state.loggedInUser) {
                const userEmail = profile.email || profile.id + '@facebook.com';
                const userName = profile.name || 'Facebook User';
                const userAvatar = (profile.picture && profile.picture.data && profile.picture.data.url) ? profile.picture.data.url : 'https://api.dicebear.com/7.x/bottts/svg?seed=facebook';
                handleUserSessionInit(userEmail, userName, userAvatar);
            }
        });
    } else if (response.status === 'not_authorized') {
        console.log('ผู้ใช้เข้าสู่ระบบ Facebook แล้ว แต่ยังไม่ได้อนุมัติแอป');
    } else {
        console.log('ผู้ใช้ยังไม่ได้เข้าสู่ระบบ Facebook');
    }
}

function loginWithFacebook() {
    if (!checkPdpaConsentState()) return;
    console.log("Initiating Facebook Login via Firebase...");
    const btn = document.getElementById('btn-login-facebook');
    const originalHtml = btn ? btn.innerHTML : '';
    if (btn) {
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> <span style="font-weight: 500;">กำลังเข้าสู่ระบบ Facebook...</span>';
        btn.disabled = true;
    }

    if (typeof auth !== 'undefined' && auth) {
        const provider = new firebase.auth.FacebookAuthProvider();
        provider.addScope('email');
        provider.addScope('public_profile');

        auth.signInWithPopup(provider)
            .then((result) => {
                if (btn) { btn.innerHTML = originalHtml; btn.disabled = false; }
                const user = result.user;
                const userEmail = user.email || (user.providerData && user.providerData[0] && user.providerData[0].email) || user.uid + '@facebook.com';
                const userName = user.displayName || 'Facebook User';
                const userAvatar = user.photoURL || `https://api.dicebear.com/7.x/bottts/svg?seed=${user.uid}`;
                
                showToast(`🔵 เข้าสู่ระบบผ่าน Facebook สำเร็จ! ยินดีต้อนรับคุณ ${userName}`, 'success');
                handleUserSessionInit(userEmail, userName, userAvatar);
            })
            .catch((err) => {
                if (btn) { btn.innerHTML = originalHtml; btn.disabled = false; }
                console.error("Facebook Login error:", err);
                if (err.code === 'auth/popup-blocked') {
                    showToast('⚠️ เบราว์เซอร์ของคุณบล็อกหน้าต่าง Pop-up กรุณาอนุญาต Pop-up', 'error');
                } else {
                    showToast('⚠️ เกิดข้อผิดพลาดในการเข้าสู่ระบบด้วย Facebook', 'error');
                }
            });
    } else {
        if (btn) { btn.innerHTML = originalHtml; btn.disabled = false; }
        showToast('⚠️ ระบบเชื่อมต่อ Firebase Auth ยังไม่พร้อมใช้งาน', 'error');
    }
}

let sessionInitUid = null;
async function handleUserSessionInit(identifier, displayName, photoURL) {
    if (!identifier) identifier = 'unknown@flixo.com';
    const cleanId = identifier.toLowerCase();
    if (!isFirebaseEnabled) {
        fallbackLocalLogin(cleanId, displayName, photoURL);
        return;
    }

    const signedIn = auth?.currentUser;
    const authPhone = signedIn?.phoneNumber?.replace(/^\+66/, '0');
    if (!signedIn?.uid || signedIn.isAnonymous || (signedIn.email?.toLowerCase() !== cleanId && authPhone !== cleanId)) {
        showToast('กรุณาเข้าสู่ระบบด้วย Firebase Authentication ให้สำเร็จก่อน', 'error');
        document.getElementById('login-container').style.display = 'flex';
        return;
    }
    if (sessionInitUid === signedIn.uid) return;
    sessionInitUid = signedIn.uid;

    const searchField = cleanId.includes('@') ? 'email' : 'phone';
    try {
        if (!db) throw new Error('Firestore unavailable');
        const querySnapshot = await db.collection('users').where(searchField, '==', cleanId).get();
        let user;
        if (querySnapshot.empty) {
            const part1 = Math.floor(100 + Math.random() * 900).toString();
            const part2 = Math.floor(100 + Math.random() * 900).toString();
            const id = `${part1}-${part2}`;
            user = {
                id,
                name: displayName || `User ${id}`,
                [searchField]: cleanId,
                kycStatus: 'unverified',
                avatar: photoURL || `https://api.dicebear.com/7.x/bottts/svg?seed=${cleanId}`
            };
            await db.collection('users').doc(id).set(user, { merge: true });
        } else {
            user = querySnapshot.docs[0].data();
        }
        if (sessionInitUid !== signedIn.uid || auth.currentUser?.uid !== signedIn.uid) return;
        enterMainApp(user, signedIn.uid);
    } catch (err) {
        if (sessionInitUid !== signedIn.uid) return;
        sessionInitUid = null;
        console.warn('Firestore profile initialization failed:', err);
        showToast('โหลดบัญชีจาก Firestore ไม่สำเร็จ กรุณาลองใหม่', 'error');
        document.getElementById('login-container').style.display = 'flex';
    }
}

function fallbackLocalLogin(identifier, displayName, photoURL) {
    if (isFirebaseEnabled) {
        showToast('โหมดจำลองใช้ได้เฉพาะเมื่อไม่เชื่อม Firebase', 'error');
        return;
    }
    const isEmail = identifier.includes('@');
    const searchField = isEmail ? 'email' : 'phone';

    let user = MOCK_USERS.find(u => u[searchField] === identifier);
    if (!user) {
        const id = `${Math.floor(100 + Math.random() * 900)}-${Math.floor(100 + Math.random() * 900)}`;
        user = {
            id: id,
            name: displayName || `User ${id}`,
            [searchField]: identifier,
            kycStatus: 'unverified',
            avatar: photoURL || `https://api.dicebear.com/7.x/bottts/svg?seed=${identifier}`
        };
        MOCK_USERS.push(user);
    }
    if (user.email === 'tawannatv@gmail.com' || user.phone === '0830158022' || user.phone === '0831058022') {
        user.kycStatus = 'verified';
    }
    enterMainApp(user);
}

function forceLocalAdminLogin() {
    console.log("Forcing local admin login bypass...");
    const btn = document.getElementById('btn-login-google');
    if(btn) btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังเข้าสู่ระบบจำลอง...';
    setTimeout(() => {
        fallbackLocalLogin('tawannatv@gmail.com', 'FLIXO Administrator', 'https://api.dicebear.com/7.x/bottts/svg?seed=admin');
    }, 500);
}

// ==========================================================================
// Phone OTP Auth Additions
// ==========================================================================

function setupRecaptcha() {
    if (!auth) return;
    if (recaptchaVerifier) return;
    let verifier;
    verifier = new firebase.auth.RecaptchaVerifier('recaptcha-container', {
        size: 'invisible',
        callback: () => { console.log("✓ reCAPTCHA passed"); },
        'expired-callback': () => {
            if (recaptchaVerifier !== verifier) return;
            try { verifier.clear(); } catch (_) {}
            recaptchaVerifier = null;
        }
    });
    recaptchaVerifier = verifier;
}

function requestOtp() {
    if (!checkPdpaConsentState()) return;
    const input = document.getElementById('login-phone');
    const phone = input.value.trim();
    
    if (!/^0\d{9}$/.test(phone)) {
        alert('กรุณากรอกเบอร์โทรศัพท์มือถือ 10 หลัก เริ่มด้วย 0');
        return;
    }
    
    if (isFirebaseEnabled && auth) {
        const btn = document.getElementById('btn-request-otp');
        if (btn.disabled) return;
        const formattedPhone = '+66' + phone.replace(/^0/, '');
        try { setupRecaptcha(); }
        catch (error) {
            recaptchaVerifier = null;
            console.warn('reCAPTCHA setup failed:', error);
            showToast('เริ่มการยืนยันความปลอดภัยไม่ได้ กรุณาลองขอ OTP ใหม่', 'error');
            return;
        }
        
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังส่ง SMS...';
        btn.disabled = true;
        
        auth.signInWithPhoneNumber(formattedPhone, recaptchaVerifier)
            .then(result => {
                if (document.getElementById('login-phone').value.trim() !== phone) {
                    try { recaptchaVerifier?.clear(); } catch (_) {}
                    recaptchaVerifier = null;
                    btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> รับรหัส OTP';
                    btn.disabled = false;
                    showToast('เบอร์โทรเปลี่ยนแล้ว กรุณาขอ OTP สำหรับเบอร์ปัจจุบันอีกครั้ง', 'warning');
                    return;
                }
                confirmationResult = result;
                document.getElementById('otp-phone-display').innerText = formatPhoneNumber(phone);
                document.getElementById('login-step-phone').classList.remove('active');
                document.getElementById('login-step-otp').classList.add('active');
                btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> รับรหัส OTP';
                btn.disabled = false;
                setTimeout(() => document.getElementById('otp-single-input').focus(), 400);
            })
            .catch(err => {
                btn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> รับรหัส OTP';
                btn.disabled = false;
                try { recaptchaVerifier?.clear(); } catch (_) {}
                recaptchaVerifier = null;
                console.warn('Firebase SMS auth error:', err);
                showToast('ส่ง OTP ไม่สำเร็จ กรุณาลองอีกครั้ง', 'error');
            });
    } else {
        if (isFirebaseEnabled) {
            showToast('ระบบยืนยัน OTP ยังไม่พร้อม กรุณาลองใหม่ภายหลัง', 'error');
            return;
        }
        const otp = Math.floor(100000 + Math.random() * 900000).toString();
        state.otpCode = otp;
        document.getElementById('otp-phone-display').innerText = formatPhoneNumber(phone);
        document.getElementById('login-step-phone').classList.remove('active');
        document.getElementById('login-step-otp').classList.add('active');
        setTimeout(() => {
            triggerSmsNotification(otp);
            const otpInput = document.getElementById('otp-single-input');
            if (otpInput) { otpInput.value = ''; otpInput.focus(); }
        }, 400);
    }
}

function verifyOtp() {
    const otpInput = document.getElementById('otp-single-input');
    const entered = otpInput ? otpInput.value.trim() : '';
    
    if (entered.length < 6) {
        alert('กรุณากรอกรหัส OTP ให้ครบ 6 หลัก');
        return;
    }
    
    const phone = document.getElementById('login-phone').value.trim();
    
    if (isFirebaseEnabled && auth && confirmationResult) {
        const btn = document.getElementById('btn-verify-otp');
        if (btn.disabled) return;
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังยืนยัน...';
        btn.disabled = true;
        
        confirmationResult.confirm(entered)
            .then(() => {
                btn.innerHTML = '<i class="fa-solid fa-lock-open"></i> ยืนยันรหัส OTP และเข้าสู่ระบบ';
                btn.disabled = false;
                confirmationResult = null;
                closeSmsNotification();
                handleUserSessionInit(phone);
            })
            .catch(err => {
                btn.innerHTML = '<i class="fa-solid fa-lock-open"></i> ยืนยันรหัส OTP และเข้าสู่ระบบ';
                btn.disabled = false;
                console.error("OTP verify error:", err);
                
                if (err.code === 'auth/code-expired') {
                    goBackToPhone();
                    showToast('OTP หมดอายุแล้ว กรุณาขอรหัสใหม่', 'warning');
                    return;
                }
                let msg = 'รหัส OTP ไม่ถูกต้อง';
                if (err.code === 'auth/invalid-verification-code') msg = 'รหัส OTP ไม่ถูกต้อง กรุณาลองใหม่';
                alert('❌ ' + msg);
                if (otpInput) { otpInput.value = ''; otpInput.focus(); }
            });
    } else {
        if (isFirebaseEnabled) {
            showToast('ยังไม่มีคำขอ OTP ที่ Firebase ยืนยัน กรุณาขอรหัสใหม่', 'error');
            return;
        }
        if (entered !== state.otpCode) {
            alert('รหัส OTP ไม่ถูกต้อง ดูรหัสจากป๊อปอัปสีส้มด้านบนหน้าจอ');
            if (otpInput) { otpInput.value = ''; otpInput.focus(); }
            return;
        }
        closeSmsNotification();
        handleUserSessionInit(phone);
    }
}

function goBackToPhone() {
    if (isFirebaseEnabled && document.getElementById('btn-verify-otp')?.disabled) {
        showToast('กำลังตรวจรหัส OTP กรุณารอผลก่อนเปลี่ยนเบอร์', 'info');
        return;
    }
    confirmationResult = null;
    try { recaptchaVerifier?.clear(); } catch (_) {}
    recaptchaVerifier = null;
    const otpInput = document.getElementById('otp-single-input');
    if (otpInput) otpInput.value = '';
    document.getElementById('login-step-otp').classList.remove('active');
    document.getElementById('login-step-phone').classList.add('active');
}

function claimActiveSession(user) {
    const sessionId = generateSessionId();
    state.mySessionId = sessionId;
    const isCurrentSession = () => state.loggedInUser === user && state.mySessionId === sessionId;
    const failSession = () => {
        if (!isCurrentSession()) return;
        try { localStorage.removeItem('flixo_saved_session'); } catch (_) {}
        if (typeof auth !== 'undefined' && auth) auth.signOut();
        resetSessionState();
        showToast('ยืนยันการเข้าสู่ระบบไม่สำเร็จ กรุณาลองใหม่', 'error');
    };
    return db.collection('users').doc(user.id).update({ activeSessionId: sessionId })
        .then(() => {
            if (!isCurrentSession()) return false;
            activeUnsubscribers.session = db.collection('users').doc(user.id).onSnapshot(docSnap => {
                if (!isCurrentSession()) return;
                const data = docSnap.data();
                if (data && data.activeSessionId && data.activeSessionId !== sessionId) forceLogoutOtherSession();
            }, failSession);
            return true;
        })
        .catch(() => {
            failSession();
            return false;
        });
}

function loadRoomPreferences(userId) {
    let failed = false;
    for (const [field, key] of [
        ['archivedRooms', 'archived'], ['pinnedRooms', 'pinned'],
        ['closedRooms', 'closed'], ['deletedRooms', 'deleted']
    ]) {
        state[field] = [];
        try {
            const raw = localStorage.getItem(`flixo_${key}_rooms_${userId}`);
            if (!raw) continue;
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed) || !parsed.every(id => typeof id === 'string')) throw new Error('Invalid room preference');
            state[field] = parsed;
        } catch (_) {
            failed = true;
        }
    }
    return failed;
}

function enterMainApp(user, authUid = null) {
    state.loggedInUser = user;
    state.sessionAuthUid = authUid;
    state.loginStep = 'app';
    
    // Save session for auto-login on refresh
    try {
        localStorage.setItem('flixo_saved_session', JSON.stringify({ identifier: user.email || user.phone, displayName: user.name, photoURL: user.avatar }));
    } catch(e) {}
    
    const preferencesLoadFailed = loadRoomPreferences(user.id);
    
    document.getElementById('login-container').style.display = 'none';
    document.getElementById('app-container').style.display = 'block';
    
    document.getElementById('user-id-display').innerText = `ID: ${user.id}`;
    document.getElementById('user-avatar-img').src = user.avatar;
    const displayId = document.getElementById('user-display-id');
    if (displayId) displayId.innerText = user.id;
    const profileName = document.getElementById('profile-name-display');
    if (profileName) profileName.innerText = `คุณ ${user.name || user.id}`;
    
    startKycSession();
    // Switch view
    changeAppTab('dashboard');

    // Initialize Real-time Database Listeners if available
    initRealtimeListeners();
    startPresenceHeartbeat();

    // Single-session-per-account enforcement: claim this login as the active
    // session, then (only once that claim is committed) watch for another
    // device overwriting it. Attaching the listener before the write commits
    // would see the previous session's id on the first snapshot and
    // immediately kick this brand-new login out.
    updateViews();

    const showLoginFeedback = () => {
        if (state.loggedInUser !== user) return;
        showToast(`✓ เข้าสู่ระบบสำเร็จ! ID: ${user.id}`, 'success');
        if (preferencesLoadFailed) showToast('อ่านการตั้งค่ารายการดีลบางส่วนไม่ได้ ระบบใช้ค่าเริ่มต้นสำหรับรายการนั้น', 'warning');
    };
    if (isFirebaseEnabled && db) {
        claimActiveSession(user).then(claimed => { if (claimed) showLoginFeedback(); });
    } else {
        showLoginFeedback();
    }
}

function resetSessionState() {
    sessionInitUid = null;
    stopKycSession();
    unsubscribeAllListeners();
    stopPresenceHeartbeat();
    if (adminOnlineCountInterval) { clearInterval(adminOnlineCountInterval); adminOnlineCountInterval = null; }
    state.mySessionId = null;
    state.loggedInUser = null;
    state.sessionAuthUid = null;
    state.loginStep = 'phone';
    state.rooms = [];
    state.activeRoomId = null;
    state.activeRoomMessages = [];
    state.disputes = [];
    state.activeDisputeId = null;
    state.adminDisputeMessages = [];
    state.kycQueue = [];
    state.searchQuery = '';
    state.searchResult = null;
    state.archivedRooms = [];
    state.showArchived = false;
    state.archivedDisputes = [];
    state.adminDisputesLoadState = 'ready';
    state.showArchivedDisputes = false;
    clearPendingSearchedDeal();
    searchedDealOpenError = '';
    state.pinnedRooms = [];
    state.closedRooms = [];
    state.deletedRooms = [];
    state.notifTimestamps = {};

    document.getElementById('login-phone').value = '';
    const otpInput = document.getElementById('otp-single-input');
    if (otpInput) otpInput.value = '';

    document.getElementById('app-container').style.display = 'none';
    document.getElementById('login-container').style.display = 'flex';
    document.getElementById('login-step-otp').classList.remove('active');
    document.getElementById('login-step-phone').classList.add('active');
    closeSmsNotification();
}

function logout() {
    if (confirm('คุณต้องการออกจากระบบหรือไม่?')) {
        try { localStorage.removeItem('flixo_saved_session'); } catch(e) {}
        if (typeof auth !== 'undefined' && auth) auth.signOut();
        resetSessionState();
    }
}

function forceLogoutOtherSession() {
    try { localStorage.removeItem('flixo_saved_session'); } catch(e) {}
    if (typeof auth !== 'undefined' && auth) auth.signOut();
    resetSessionState();
    alert('บัญชีของคุณถูกเข้าสู่ระบบจากอุปกรณ์/เบราว์เซอร์อื่น ระบบอนุญาตให้ใช้งานได้ครั้งละ 1 อุปกรณ์เท่านั้น กรุณาเข้าสู่ระบบใหม่หากต้องการใช้งานที่นี่');
}

function formatPhoneNumber(num) {
    if (num.length === 10) {
        return `${num.slice(0,3)}-${num.slice(3,6)}-${num.slice(6)}`;
    }
    return num;
}

// ==========================================================================
// Database Synchronizers (Multiplayer Realtime vs Fallback Local)
// UI convenience only. Real admin authorization must be enforced by the backend.
function hasAdminUiAccess() {
    if (!state.loggedInUser) return false;
    if (isFirebaseEnabled) return kycState.isAdmin === true;
    return state.loggedInUser.id === '000-001' || ['0830158022', '0831058022'].includes(state.loggedInUser.phone);
}

// ==========================================================================

let roomsListenerRequest = 0;
let roomsLoadState = 'ready';
let pendingSearchedDeal = null;
let searchedDealOpenError = '';
function clearPendingSearchedDeal() {
    if (pendingSearchedDeal?.timer) clearTimeout(pendingSearchedDeal.timer);
    pendingSearchedDeal = null;
}
function initRealtimeListeners() {
    if (!isFirebaseEnabled || !state.loggedInUser) return;
    const request = ++roomsListenerRequest;
    const sessionUser = state.loggedInUser;
    if (activeUnsubscribers.rooms) activeUnsubscribers.rooms();
    if (activeUnsubscribers.users) activeUnsubscribers.users();
    activeUnsubscribers.rooms = null;
    activeUnsubscribers.users = null;
    roomsLoadState = 'loading';
    renderDealsSidebar();
    try {
        const isAdmin = hasAdminUiAccess();
        
        // 1. Listen to Deals (All rooms for admin, or user-specific rooms for regular members)
        let roomsRef = db.collection('rooms');
        let roomsQuery = isAdmin ? roomsRef : roomsRef.where('ids', 'array-contains', sessionUser.id);
        
        activeUnsubscribers.rooms = roomsQuery.onSnapshot(snapshot => {
            if (request !== roomsListenerRequest || state.loggedInUser !== sessionUser || (isAdmin && !hasAdminUiAccess())) return;
            let roomsList = [];
            snapshot.forEach(doc => {
                const data = doc.data();
                data.id = doc.id;
                data.activeRole = (data.buyerId === sessionUser.id) ? 'buyer' : 'seller';
                roomsList.push(data);
            });
            roomsLoadState = 'ready';
            state.rooms = roomsList;

            const previousRoomId = state.activeRoomId;
            if (!roomsList.some(room => room.id === state.activeRoomId && (room.buyerId === sessionUser.id || room.sellerId === sessionUser.id))) {
                state.activeRoomId = roomsList.find(room => room.buyerId === sessionUser.id || room.sellerId === sessionUser.id)?.id || null;
                state.activeRoomMessages = [];
            }
            const searchedRoom = pendingSearchedDeal?.user === sessionUser
                ? roomsList.find(room => room.id === pendingSearchedDeal.id && (room.buyerId === sessionUser.id || room.sellerId === sessionUser.id))
                : null;
            if (searchedRoom) {
                state.activeRoomId = searchedRoom.id;
                state.showArchived = state.archivedRooms.includes(searchedRoom.id);
                clearPendingSearchedDeal();
            }
            if (previousRoomId && previousRoomId !== state.activeRoomId) showMobileDealList();
            if (!state.activeRoomId && activeUnsubscribers.messages) {
                activeUnsubscribers.messages();
                activeUnsubscribers.messages = null;
                chatMessageListenerRequest++;
            }

            // Re-render sidebar, active chat details & admin panel
            renderDealsSidebar();
            renderDealChatWindow();
            if (searchedRoom) document.getElementById('panel-deals').classList.add('mobile-room-open');
            if (state.activeRoomId && state.activeRoomId !== previousRoomId) listenToActiveChatMessages(state.activeRoomId);
            if (isAdmin) renderAdminPanel();

            checkAutoReleaseEscrow(roomsList);
        }, err => {
            if (request !== roomsListenerRequest || state.loggedInUser !== sessionUser) return;
            console.error("Rooms listener error:", err);
            roomsLoadState = 'error';
            clearPendingSearchedDeal();
            state.rooms = [];
            const hadActiveRoom = !!state.activeRoomId;
            state.activeRoomId = null;
            state.activeRoomMessages = [];
            if (hadActiveRoom) showMobileDealList();
            if (activeUnsubscribers.messages) {
                activeUnsubscribers.messages();
                activeUnsubscribers.messages = null;
                chatMessageListenerRequest++;
            }
            renderDealsSidebar();
            renderDealChatWindow();
        });
            
        // KYC is accessed only through authenticated callable functions.
        // Dispute evidence and callback details belong only in the admin queue.
        listenToAdminDisputes(isAdmin);

        // 4. Spec 1.3.4.1: presence for the admin dashboard's online-user count.
        // Every user's client writes a `lastActiveAt` heartbeat (startPresenceHeartbeat);
        // admins listen to the whole users collection and count who's recently active.
        if (isAdmin) {
            activeUnsubscribers.users = db.collection('users').onSnapshot(snapshot => {
                if (request !== roomsListenerRequest || state.loggedInUser !== sessionUser || !hasAdminUiAccess()) return;
                const list = [];
                snapshot.forEach(doc => list.push(doc.data()));
                state_allUsersPresence = list;
                updateOnlineUserCountDisplay();
            });
            if (adminOnlineCountInterval) clearInterval(adminOnlineCountInterval);
            // Refresh just the stat text periodically too (not a full re-render), so the
            // count decays even without a new write — a user who stopped sending
            // heartbeats would otherwise look online forever.
            adminOnlineCountInterval = setInterval(updateOnlineUserCountDisplay, 30 * 1000);
        }
    } catch(e) {
        console.warn("initRealtimeListeners error caught safely:", e);
        if (request === roomsListenerRequest && state.loggedInUser === sessionUser) {
            roomsLoadState = 'error';
            clearPendingSearchedDeal();
            const hadActiveRoom = !!state.activeRoomId;
            state.rooms = [];
            state.activeRoomId = null;
            state.activeRoomMessages = [];
            if (activeUnsubscribers.messages) {
                activeUnsubscribers.messages();
                activeUnsubscribers.messages = null;
                chatMessageListenerRequest++;
            }
            if (hadActiveRoom) showMobileDealList();
            renderDealsSidebar();
            renderDealChatWindow();
        }
    }
}

let adminDisputeListenerRequest = 0;
let adminDisputeMessageRequest = 0;
function listenToAdminDisputes(isAdmin) {
    const request = ++adminDisputeListenerRequest;
    adminDisputeMessageRequest++;
    if (activeUnsubscribers.disputes) {
        activeUnsubscribers.disputes();
        activeUnsubscribers.disputes = null;
    }
    state.disputes = [];
    state.activeDisputeId = null;
    state.adminDisputeMessages = [];
    state.adminDisputeLogsState = 'ready';
    state.adminDisputesLoadState = 'ready';
    if (!isAdmin || !hasAdminUiAccess()) return;
    if (!db) {
        state.adminDisputesLoadState = 'error';
        renderAdminPanel();
        return;
    }
    state.adminDisputesLoadState = 'loading';
    renderAdminPanel();
    activeUnsubscribers.disputes = db.collection('disputes').onSnapshot(snapshot => {
        if (request !== adminDisputeListenerRequest || !hasAdminUiAccess()) return;
        const list = [];
        snapshot.forEach(doc => list.push({ ...doc.data(), id: doc.id }));
        state.disputes = list;
        state.adminDisputesLoadState = 'ready';
        if (state.activeDisputeId && !list.some(ticket => ticket.id === state.activeDisputeId)) {
            adminDisputeMessageRequest++;
            state.activeDisputeId = null;
            state.adminDisputeMessages = [];
            state.adminDisputeLogsState = 'ready';
        }
        renderAdminPanel();
    }, err => {
        if (request !== adminDisputeListenerRequest) return;
        console.error('Admin disputes listener failed:', err);
        state.disputes = [];
        state.activeDisputeId = null;
        state.adminDisputeMessages = [];
        state.adminDisputeLogsState = 'error';
        state.adminDisputesLoadState = 'error';
        renderAdminPanel();
    });
}

function unsubscribeAllListeners() {
    roomsListenerRequest++;
    adminDisputeListenerRequest++;
    adminDisputeMessageRequest++;
    chatMessageListenerRequest++;
    for (let key in activeUnsubscribers) {
        if (activeUnsubscribers[key]) {
            activeUnsubscribers[key]();
            activeUnsubscribers[key] = null;
        }
    }
}

// Delivery confirmation and any four-day release must be handled by a trusted
// server after verifying carrier events. A browser must never infer delivery
// from elapsed time or write deliveredAt based on a tracking number alone.
function checkAutoReleaseEscrow(rooms) {
    // Deliberately disabled until a server scheduler can verify delivery,
    // disputes and provider-controlled payout. Client timestamps prove none of these.
}

// Retention needs a trusted server job and reviewed policy. Browsers never
// delete dispute records based on local clocks or fields from a client snapshot.

// Setup real-time listener for current chat room messages (using clientTimestamp to prevent local null timestamp bugs)
let chatMessageListenerRequest = 0;
let chatMessagesLoadState = 'ready';
function retryActiveChatMessages() {
    if (state.activeRoomId) listenToActiveChatMessages(state.activeRoomId);
}
function listenToActiveChatMessages(roomId) {
    const request = ++chatMessageListenerRequest;
    if (activeUnsubscribers.messages) {
        activeUnsubscribers.messages();
        activeUnsubscribers.messages = null;
    }
    const room = state.rooms.find(r => r.id === roomId);
    const userId = state.loggedInUser?.id;
    if (!room || (room.buyerId !== userId && room.sellerId !== userId)) {
        state.activeRoomMessages = [];
        chatMessagesLoadState = 'ready';
        renderDealChatWindow();
        return;
    }
    
    if (!isFirebaseEnabled) {
        chatMessagesLoadState = 'ready';
        const room = state.rooms.find(r => r.id === roomId);
        state.activeRoomMessages = room ? room.messages : [];
        // Always render the full chat window (so input area / disabled state is up-to-date)
        renderDealChatWindow();
        renderActiveChatMessagesUI();
        return;
    }
    
    // Firebase path: render window frame first so input area appears
    state.activeRoomMessages = [];
    chatMessagesLoadState = 'loading';
    renderDealChatWindow();
    renderActiveChatMessagesUI();
    
    if (!db) {
        chatMessagesLoadState = 'error';
        renderActiveChatMessagesUI();
        return;
    }
    activeUnsubscribers.messages = db.collection('rooms').doc(roomId)
        .collection('messages').orderBy('clientTimestamp')
        .onSnapshot(snapshot => {
            if (request !== chatMessageListenerRequest || state.activeRoomId !== roomId) return;
            const currentRoom = state.rooms.find(r => r.id === roomId);
            if (!currentRoom || (currentRoom.buyerId !== state.loggedInUser?.id && currentRoom.sellerId !== state.loggedInUser?.id)) {
                state.activeRoomMessages = [];
                activeUnsubscribers.messages?.();
                activeUnsubscribers.messages = null;
                renderDealChatWindow();
                return;
            }
            let msgs = [];
            snapshot.forEach(doc => {
                msgs.push({ ...doc.data(), id: doc.id });
            });
            state.activeRoomMessages = msgs;
            chatMessagesLoadState = 'ready';
            renderActiveChatMessagesUI();
        }, err => {
            if (request !== chatMessageListenerRequest || state.activeRoomId !== roomId) return;
            console.error('Loading chat messages failed:', err);
            state.activeRoomMessages = [];
            chatMessagesLoadState = 'error';
            renderActiveChatMessagesUI();
        });
}

// ==========================================================================
// Dashboard Search & Initiate Deal Logic (1.3.2.2)
// ==========================================================================

function fillSearch(val) {
    document.getElementById('search-user-id').value = val;
    searchUser();
}

function handleSearchKeypress(event) {
    if (event.key === 'Enter') {
        searchUser();
    }
}

let searchUserRequest = 0;
let searchUserPending = null;
function setSearchUserStatus(message, error = false) {
    const status = document.getElementById('search-user-status');
    if (status) {
        status.textContent = message;
        status.dataset.error = String(error);
    }
}

async function searchUser() {
    const rawInput = document.getElementById('search-user-id').value.trim();
    if (searchUserPending?.query === rawInput && searchUserPending.user === state.loggedInUser && searchUserPending.request === searchUserRequest) return;
    const request = ++searchUserRequest;
    const sessionUser = state.loggedInUser;
    state.searchResult = null;
    document.getElementById('search-result-card').style.display = 'none';
    if (!sessionUser || (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid))) {
        setSearchUserStatus('กรุณาเข้าสู่ระบบก่อนค้นหาคู่ค้า', true);
        return;
    }
    if (!/^\d{3}-?\d{3}$/.test(rawInput) && !/^\d{10}$/.test(rawInput)) {
        setSearchUserStatus('กรอก ID 6 หลัก (เช่น 123-456) หรือเบอร์โทรศัพท์ 10 หลัก', true);
        return;
    }
    
    // Format ID input (e.g. 123456 -> 123-456)
    const digitsOnly = rawInput.replace(/[^0-9]/g, '');
    let formattedId = rawInput;
    if (digitsOnly.length === 6 && !rawInput.includes('-')) {
        formattedId = `${digitsOnly.slice(0, 3)}-${digitsOnly.slice(3)}`;
    }
    
    if (formattedId === sessionUser?.id || rawInput === sessionUser?.id || (sessionUser?.phone && rawInput === sessionUser.phone)) {
        setSearchUserStatus('ไม่สามารถเปิดดีลซื้อขายกับตัวเองได้', true);
        return;
    }

    const btnSearch = document.querySelector('.search-input-wrapper button');
    searchUserPending = { query: rawInput, user: sessionUser, request };
    setSearchUserStatus('กำลังค้นหาคู่ค้า…');
    if (btnSearch) {
        btnSearch.disabled = true;
        btnSearch.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> ค้นหา...';
    }

    try {
        let foundUser = null;

        if (isFirebaseEnabled && !db) throw new Error('Firestore unavailable');
        if (isFirebaseEnabled && db) {
            // 1. Check doc ID directly
            let docSnap = await db.collection('users').doc(formattedId).get();
            if (!docSnap.exists && formattedId !== rawInput) {
                docSnap = await db.collection('users').doc(rawInput).get();
            }
            if (docSnap && docSnap.exists) {
                foundUser = docSnap.data();
            }

            // 2. Query by 'id' field
            if (!foundUser) {
                let qSnap = await db.collection('users').where('id', '==', formattedId).get();
                if (qSnap.empty && formattedId !== rawInput) {
                    qSnap = await db.collection('users').where('id', '==', rawInput).get();
                }
                if (qSnap && !qSnap.empty) {
                    foundUser = qSnap.docs[0].data();
                }
            }

            // 3. Query by 'phone' field
            if (!foundUser) {
                let qSnap = await db.collection('users').where('phone', '==', rawInput).get();
                if (qSnap && !qSnap.empty) {
                    foundUser = qSnap.docs[0].data();
                }
            }

        }

        // Local-only prototype accounts are never presented as real Firebase users.
        if (!isFirebaseEnabled && !foundUser && typeof MOCK_USERS !== 'undefined' && MOCK_USERS.length > 0) {
            foundUser = MOCK_USERS.find(u => u.id === formattedId || u.id === rawInput || u.phone === rawInput);
        }

        if (request !== searchUserRequest || state.loggedInUser !== sessionUser) return;
        if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
            setSearchUserStatus('กรุณาเข้าสู่ระบบก่อนค้นหาคู่ค้า', true);
            return;
        }
        if (foundUser && foundUser.id === sessionUser?.id) {
            setSearchUserStatus('ไม่สามารถเปิดดีลซื้อขายกับตัวเองได้', true);
            return;
        }
        if (foundUser) {
            showSearchResult(foundUser);
            setSearchUserStatus(`พบคู่ค้า ${foundUser.name || foundUser.id} เลือกบทบาทของคุณด้านล่าง`);
        } else {
            setSearchUserStatus('ไม่พบคู่ค้าในระบบ กรุณาตรวจสอบ ID หรือเบอร์โทรศัพท์', true);
        }
    } catch (err) {
        console.error("Search error:", err);
        if (request === searchUserRequest && state.loggedInUser === sessionUser) setSearchUserStatus('ค้นหาไม่สำเร็จ กรุณาลองอีกครั้ง', true);
    } finally {
        if (searchUserPending?.request === request) searchUserPending = null;
        if (btnSearch && request === searchUserRequest) {
            btnSearch.disabled = false;
            btnSearch.innerHTML = 'ค้นหา';
        }
    }
}

function showSearchResult(user) {
    state.searchResult = user;
    
    document.getElementById('result-user-avatar').src = user.avatar;
    document.getElementById('result-user-name').innerText = user.name;
    document.getElementById('result-user-id-text').innerText = `ID: ${user.id}${user.phone ? ` (${formatPhoneNumber(user.phone)})` : ''}`;
    
    const kycBadge = document.getElementById('result-user-kyc');
    if (!isFirebaseEnabled && user.kycStatus === 'verified') {
        kycBadge.className = 'badge badge-outline status-green';
        kycBadge.innerHTML = '<i class="fa-solid fa-circle-check"></i> ยืนยันจำลอง';
    } else {
        kycBadge.className = 'badge badge-outline status-red';
        kycBadge.innerHTML = isFirebaseEnabled ? '<i class="fa-solid fa-circle-info"></i> ยังตรวจ KYC คู่ค้าจากเซิร์ฟเวอร์ไม่ได้' : '<i class="fa-solid fa-circle-xmark"></i> ยังไม่ยืนยันจำลอง';
    }
    
    document.getElementById('search-result-card').style.display = 'block';
    const inst = document.querySelector('.instruction-list');
    if (inst) inst.style.display = 'none';
}

let dealCreationPending = false;
function openSearchedDeal(roomId) {
    const user = state.loggedInUser;
    if (!user || (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid))) {
        setSearchUserStatus('กรุณาเข้าสู่ระบบก่อนเปิดดีล', true);
        return;
    }
    clearPendingSearchedDeal();
    searchedDealOpenError = '';
    state.activeRoomId = roomId;
    state.showArchived = state.archivedRooms.includes(roomId);
    const pending = { id: roomId, user, timer: null };
    pendingSearchedDeal = pending;
    changeAppTab('deals');
    const room = state.rooms.find(r => r.id === roomId && (r.buyerId === user.id || r.sellerId === user.id));
    if (room) {
        clearPendingSearchedDeal();
        selectRoom(roomId);
    } else {
        pending.timer = setTimeout(() => {
            if (pendingSearchedDeal !== pending || state.loggedInUser !== user) return;
            clearPendingSearchedDeal();
            searchedDealOpenError = 'ยังไม่พบห้องสนทนาที่เปิดไว้ กรุณากลับไปค้นหาคู่ค้าแล้วลองใหม่';
            if (state.activeRoomId === roomId && !state.rooms.some(r => r.id === roomId)) state.activeRoomId = null;
            showMobileDealList();
            renderDealsSidebar();
            renderDealChatWindow();
        }, 10000);
        renderDealsSidebar();
    }
}
async function initiateDeal(role) {
    const partner = state.searchResult;
    if (!partner || dealCreationPending || !['buyer', 'seller'].includes(role)) return;
    const initiator = state.loggedInUser;
    if (!initiator || (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid))) {
        state.searchResult = null;
        document.getElementById('search-result-card').style.display = 'none';
        setSearchUserStatus('กรุณาเข้าสู่ระบบก่อนเปิดดีล', true);
        return;
    }
    
    // MANDATORY KYC VERIFICATION: Everyone must verify KYC except Admins (0830158022 or 0831058022)
    const isAdmin = hasAdminUiAccess();
    if (!isAdmin && state.loggedInUser.kycStatus !== 'verified') {
        alert('ระเบียบความปลอดภัย: สมาชิกทั่วไปทุกคนต้องผ่านการยืนยันตัวตน (e-KYC) ให้สำเร็จก่อนเริ่มดีลซื้อขายในระบบ FLIXO');
        openKycModal();
        return;
    }
    
    const buyerName = role === 'buyer' ? state.loggedInUser.name : partner.name;
    const buyerId = role === 'buyer' ? state.loggedInUser.id : partner.id;
    const sellerName = role === 'seller' ? state.loggedInUser.name : partner.name;
    const sellerId = role === 'seller' ? state.loggedInUser.id : partner.id;
    
    const topic = `ดีลซื้อขายระหว่างผู้ขาย ${sellerName} และผู้ซื้อ ${buyerName}`;
    
    if (isFirebaseEnabled) {
        const roleButtons = document.querySelectorAll('#search-result-card .role-btn');
        let roomOpened = false;
        dealCreationPending = true;
        roleButtons.forEach(button => { button.disabled = true; });
        setSearchUserStatus('กำลังเปิดห้องสนทนา…');
        try {
            if (!db) throw new Error('Firestore unavailable');
            const querySnapshot = await db.collection('rooms')
                .where('ids', 'array-contains', initiator.id).get();
            if (state.loggedInUser !== initiator || state.searchResult !== partner) return;
            if (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid) {
                state.searchResult = null;
                document.getElementById('search-result-card').style.display = 'none';
                setSearchUserStatus('กรุณาเข้าสู่ระบบก่อนเปิดดีล', true);
                return;
            }
                let existingRoom = null;
                querySnapshot.forEach(doc => {
                    const data = doc.data();
                    if (data.buyerId === buyerId && data.sellerId === sellerId && data.status !== 'closed') {
                        existingRoom = doc;
                    }
                });
                
                if (existingRoom) {
                    openSearchedDeal(existingRoom.id);
                    return;
                }
                
                const newDoc = {
                    ids: [buyerId, sellerId],
                    buyerName, buyerId,
                    sellerName, sellerId,
                    topic,
                    escrowStatus: 'none',
                    escrowAmount: 0,
                    escrowMoneyState: 'ยังไม่มีการชำระเงิน',
                    hasDispute: false,
                    dispute: null
                };
                
                const docRef = await db.collection('rooms').add(newDoc);
                if (state.loggedInUser !== initiator || state.searchResult !== partner) return;
                if (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid) {
                    state.searchResult = null;
                    document.getElementById('search-result-card').style.display = 'none';
                    setSearchUserStatus('กรุณาเข้าสู่ระบบก่อนเปิดดีล', true);
                    return;
                }
                openSearchedDeal(docRef.id);
                roomOpened = true;
                // A failed welcome message must not hide a successfully created room.
                docRef.collection('messages').add({
                            sender: 'system',
                            text: 'ห้องเจรจา FLIXO ยังไม่เปิดชำระหรือกักเงินจริง',
                            timestamp: getFormattedTime(),
                            clientTimestamp: Date.now(),
                            serverTimestamp: firebase.firestore.FieldValue.serverTimestamp(),
                            isSystem: true
                }).catch(err => console.error('Welcome message failed:', err));
        } catch (err) {
            console.error('Opening deal failed:', err);
            setSearchUserStatus('เปิดห้องสนทนาไม่สำเร็จ กรุณาลองอีกครั้ง', true);
        } finally {
            dealCreationPending = false;
            roleButtons.forEach(button => { button.disabled = false; });
        }
        if (!roomOpened) return;
    } else {
        let activeDeal = state.rooms.find(r => 
            ((r.buyerId === state.loggedInUser.id && r.sellerId === partner.id && role === 'buyer') ||
            (r.sellerId === state.loggedInUser.id && r.buyerId === partner.id && role === 'seller')) &&
            !state.closedRooms.includes(r.id) && r.status !== 'closed'
        );
        
        if (activeDeal) {
            activeDeal.activeRole = role;
            openSearchedDeal(activeDeal.id);
            updateViews();
            return;
        }
        
        const dealId = state.rooms.length + 1;
        const newRoom = {
            id: dealId,
            buyerName, buyerId,
            sellerName, sellerId,
            topic,
            escrowStatus: 'none',
            escrowAmount: 0,
            escrowMoneyState: 'ยังไม่มีการโอนเงินกักเก็บ',
            hasDispute: false,
            dispute: null,
            activeRole: role,
            messages: [
                { sender: 'system', text: 'ห้องเจรจา FLIXO โหมดจำลอง ไม่มีการชำระหรือกักเงินจริง', timestamp: getFormattedTime(), clientTimestamp: Date.now(), isSystem: true }
            ]
        };
        state.rooms.push(newRoom);
        openSearchedDeal(dealId);
        updateViews();
        
        if (role === 'buyer') {
            setTimeout(() => {
                newRoom.messages.push({
                    sender: sellerId,
                    text: 'สวัสดีครับ ปล่อยดีลคุ้มครองโดยบัญชีตัวกลางของ FLIXO ปลอดภัยแน่นอน เดี๋ยวผมออกใบเสนอราคาให้นะครับ',
                    timestamp: getFormattedTime(),
                    clientTimestamp: Date.now() + 10
                });
                updateViews();
            }, 1000);
        }
    }
    
    document.getElementById('search-user-id').value = '';
    document.getElementById('search-result-card').style.display = 'none';
    const inst = document.querySelector('.instruction-list');
    if (inst) inst.style.display = 'block';
    state.searchResult = null;
}

// ==========================================================================
// Unified Core Navigation & Tab Router
// ==========================================================================

function changeAppTab(tab) {
    // SECURITY ACCESS CONTROL: Only phone 0830158022 or 0831058022 can access admin tab (Frontend protection)
    if (tab === 'admin') {
        const isAdmin = hasAdminUiAccess();
        if (!isAdmin) {
            alert('❌ [ความปลอดภัย FLIXO]: ปฏิเสธการเข้าถึง! บัญชีของคุณไม่มีสิทธิ์เข้าใช้งานระบบผู้ดูแลระบบ (Admin Only)');
            return; // Block navigation
        }
    }
    
    state.activeTab = tab;
    if (tab === 'deals') {
        document.getElementById('panel-deals').classList.remove('mobile-room-open');
    }
    
    document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
    document.getElementById(`tab-${tab}`).classList.add('active');
    
    document.querySelectorAll('.role-panel').forEach(p => p.classList.remove('active'));
    
    if (tab === 'dashboard') {
        document.getElementById('panel-dashboard').classList.add('active');
    } else if (tab === 'deals') {
        document.getElementById('panel-deals').classList.add('active');
    } else if (tab === 'admin') {
        document.getElementById('panel-admin').classList.add('active');
    }
    
    updateViews();
}

function updateViews() {
    if (state.loginStep !== 'app') return;
    
    const isAdmin = hasAdminUiAccess();
    
    // Toggle Admin Portal tab button visibility in the header dynamically
    const adminTabBtn = document.getElementById('tab-admin');
    if (adminTabBtn) {
        adminTabBtn.style.display = isAdmin ? 'flex' : 'none';
    }
    
    // Toggle Simulator Bar visibility dynamically (visible only to admin)
    const simBar = document.getElementById('admin-simulator-bar');
    if (simBar) {
        simBar.style.display = isAdmin ? 'flex' : 'none';
    }
    
    renderProfileKyc();
    renderDealsSidebar();
    
    if (state.activeRoomId) {
        listenToActiveChatMessages(state.activeRoomId);
    } else {
        renderDealChatWindow();
    }
    
    renderAdminPanel();
    if (state.loggedInUser) updateBankInfoDisplay();
}

function renderProfileKyc() {
    applyRealKycStatus();
    const kycBadge = document.getElementById('user-kyc-status');
    const dashboardKycBox = document.getElementById('dashboard-kyc-status-text');
    const dashboardKycBadge = document.getElementById('dashboard-kyc-status-badge');
    const dashboardKycBtn = document.getElementById('btn-kyc-dashboard-trigger');
    const dashboardAvatar = document.getElementById('dashboard-avatar-img');
    
    if (dashboardAvatar && state.loggedInUser) {
        dashboardAvatar.src = state.loggedInUser.avatar || 'https://api.dicebear.com/7.x/bottts/svg?seed=user';
    }
    
    const isEn = currentAppLang === 'en';
    
    if (state.loggedInUser.kycStatus === 'verified') {
        if(kycBadge) {
            kycBadge.className = 'badge badge-outline status-green';
            kycBadge.innerHTML = `<i class="fa-solid fa-circle-check"></i> ${isEn ? 'e-KYC Verified' : 'ยืนยัน e-KYC แล้ว'}`;
        }
        if(dashboardKycBox) {
            dashboardKycBox.className = 'profile-kyc-status-text text-center mt-10 verified status-green';
            dashboardKycBox.innerHTML = `<i class="fa-solid fa-circle-check"></i> ${isEn ? 'Identity Verified (Access granted)' : 'ยืนยันตัวตนสำเร็จแล้ว (มีสิทธิ์ทำสัญญาในระบบ)'}`;
        }
        if(dashboardKycBadge) {
            dashboardKycBadge.className = 'badge badge-outline status-green';
            dashboardKycBadge.innerHTML = `<i class="fa-solid fa-circle-check"></i> ${isEn ? 'e-KYC Verified' : 'ยืนยัน e-KYC แล้ว'}`;
        }
        if(dashboardKycBtn) dashboardKycBtn.style.display = 'none';
    } else if (state.loggedInUser.kycStatus === 'pending') {
        if(kycBadge) {
            kycBadge.className = 'badge badge-outline text-warning';
            kycBadge.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${isEn ? 'Pending Review' : 'รอดำเนินการ'}`;
        }
        if(dashboardKycBox) {
            dashboardKycBox.className = 'profile-kyc-status-text text-center mt-10 text-warning';
            dashboardKycBox.innerHTML = `<i class="fa-solid fa-spinner fa-spin"></i> ${isEn ? 'Documents under admin review' : 'เอกสารกำลังรอตรวจสอบโดยผู้ดูแลระบบ'}`;
        }
        if(dashboardKycBtn) { dashboardKycBtn.style.display = 'block'; }
    } else if (state.loggedInUser.kycStatus === 'failed') {
        if(kycBadge) {
            kycBadge.className = 'badge badge-outline status-red';
            kycBadge.innerHTML = `<i class="fa-solid fa-circle-exclamation"></i> ${isEn ? 'Verification Failed' : 'ยื่นตรวจไม่ผ่าน'}`;
        }
        if(dashboardKycBox) {
            dashboardKycBox.className = 'profile-kyc-status-text text-center mt-10 status-red';
            dashboardKycBox.innerHTML = `<i class="fa-solid fa-circle-exclamation"></i> ${isEn ? 'Verification failed, please resubmit' : 'ตรวจสอบล้มเหลว กรุณายื่นเอกสารอีกครั้ง'}`;
        }
        if(dashboardKycBtn) dashboardKycBtn.style.display = 'block';
    } else {
        if(kycBadge) {
            kycBadge.className = 'badge badge-outline';
            kycBadge.innerHTML = `<i class="fa-solid fa-circle-xmark status-red"></i> ${isEn ? 'Unverified e-KYC' : 'ยังไม่ได้ยืนยัน e-KYC'}`;
        }
        if(dashboardKycBox) {
            dashboardKycBox.className = 'profile-kyc-status-text text-center mt-10';
            dashboardKycBox.innerHTML = isEn ? 'Identity Unverified' : 'ยังไม่ได้ยืนยันตัวตน';
        }
        if(dashboardKycBadge) {
            dashboardKycBadge.className = 'badge badge-outline status-red';
            dashboardKycBadge.innerHTML = `<i class="fa-solid fa-circle-xmark"></i> ${isEn ? 'Identity Unverified' : 'ยังไม่ได้ยืนยันตัวตน'}`;
        }
        if(dashboardKycBtn) dashboardKycBtn.style.display = 'block';
    }
}

function renderDealsSidebar() {
    const listDiv = document.getElementById('user-chat-list');
    const badgeCount = document.getElementById('user-deal-badge');
    if (isFirebaseEnabled && roomsLoadState !== 'ready') {
        listDiv.innerHTML = roomsLoadState === 'loading'
            ? '<div class="text-center text-muted p-10 font-12" role="status">กำลังโหลดรายการดีล…</div>'
            : '<div class="text-center text-muted p-10 font-12" role="alert">โหลดรายการดีลไม่สำเร็จ <button type="button" class="btn-secondary btn-sm" onclick="initRealtimeListeners()">ลองใหม่</button></div>';
        if (badgeCount) badgeCount.textContent = '0';
        return;
    }
    
    // Close any open context menus
    document.querySelectorAll('.deal-context-menu').forEach(m => m.remove());
    
    const visibleRooms = state.rooms.filter(r => {
        if (!state.loggedInUser || (r.buyerId !== state.loggedInUser.id && r.sellerId !== state.loggedInUser.id)) return false;
        if (state.deletedRooms && state.deletedRooms.includes(r.id)) return false;
        return state.showArchived ? state.archivedRooms.includes(r.id) : !state.archivedRooms.includes(r.id);
    });
    // The nav badge counts current deals even while the archived list is open.
    // Keep it aligned with the rooms that can appear in the current-deals list.
    if (badgeCount) {
        badgeCount.textContent = String(state.rooms.filter(r =>
            state.loggedInUser && (r.buyerId === state.loggedInUser.id || r.sellerId === state.loggedInUser.id) &&
            !state.deletedRooms.includes(r.id) && !state.archivedRooms.includes(r.id)
        ).length);
    }
    
    // Sort: pinned first
    visibleRooms.sort((a, b) => {
        const aPinned = state.pinnedRooms.includes(a.id) ? 1 : 0;
        const bPinned = state.pinnedRooms.includes(b.id) ? 1 : 0;
        return bPinned - aPinned;
    });
    
    const isEn = currentAppLang === 'en';
    
    // Archive button highlight & label
    const archiveBtn = document.getElementById('btn-show-archived');
    const archiveLabel = document.getElementById('txt-btn-archive-label');
    if (archiveBtn) {
        if (state.showArchived) {
            archiveBtn.classList.add('active');
            if (archiveLabel) archiveLabel.textContent = isEn ? 'Active Deals' : 'ดีลปัจจุบัน';
        } else {
            archiveBtn.classList.remove('active');
            if (archiveLabel) archiveLabel.textContent = isEn ? 'Archived' : 'คลังดีล';
        }
    }
    
    if (visibleRooms.length === 0) {
        if (pendingSearchedDeal?.user === state.loggedInUser) {
            listDiv.innerHTML = '<div class="text-center text-muted p-10 font-12" role="status">กำลังเปิดห้องสนทนา รอข้อมูลดีลจากเซิร์ฟเวอร์…</div>';
            return;
        }
        if (searchedDealOpenError) {
            listDiv.innerHTML = `<div class="text-center text-muted p-10 font-12" role="alert">${searchedDealOpenError}</div>`;
            return;
        }
        const emptyMsg = state.showArchived 
            ? (isEn ? 'No archived deals' : 'ไม่มีดีลที่เก็บไว้')
            : (isEn ? 'No active trading deals' : 'ไม่มีดีลซื้อขายที่กำลังดำเนินการ');
        listDiv.innerHTML = `<div class="text-center text-muted p-10 font-12">${emptyMsg}</div>`;
        return;
    }
    
    let html = pendingSearchedDeal?.user === state.loggedInUser
        ? '<div class="text-center text-muted p-10 font-12" role="status">กำลังเปิดห้องสนทนา รอข้อมูลดีลจากเซิร์ฟเวอร์…</div>'
        : searchedDealOpenError ? `<div class="text-center text-muted p-10 font-12" role="alert">${searchedDealOpenError}</div>` : '';
    visibleRooms.forEach(room => {
        const isBuyer = room.buyerId === state.loggedInUser.id;
        const partnerName = isBuyer ? room.sellerName : room.buyerName;
        const isPinned = state.pinnedRooms.includes(room.id);
        const isArchived = state.archivedRooms.includes(room.id);
        
        let statusBadge = '';
        if (room.escrowStatus === 'held') statusBadge = `<span class="chat-item-badge held">${isFirebaseEnabled ? (isEn ? 'Hold unverified' : 'Hold ยังไม่ยืนยัน') : (isEn ? 'Demo hold' : 'กักยอดจำลอง')}</span>`;
        else if (room.escrowStatus === 'released') statusBadge = `<span class="chat-item-badge released">${isFirebaseEnabled ? (isEn ? 'Payout unverified' : 'ยังไม่ยืนยันการโอน') : (isEn ? 'Demo complete' : 'จบดีลจำลอง')}</span>`;
        else if (room.escrowStatus === 'suspended') statusBadge = `<span class="chat-item-badge suspended">${isEn ? 'Suspended' : 'ระงับดีล'}</span>`;
        
        const isActive = state.activeRoomId === room.id ? 'active' : '';
        const roleText = isBuyer ? (isEn ? 'Buyer' : 'ผู้ซื้อ') : (isEn ? 'Seller' : 'ผู้ขาย');
        const partnerId = isBuyer ? room.sellerId : room.buyerId;
        const pinIcon = isPinned ? '<i class="fa-solid fa-thumbtack pin-icon" title="ปักหมุดอยู่"></i>' : '';
        const customNickname = getPartnerNickname(room.id, partnerId);
        
        const titleText = customNickname 
            ? `<span style="color:var(--primary); font-weight:700;">✏️ ${escapeHtml(customNickname)}</span> <span style="font-size:11px; opacity:0.75;">(${roleText})</span>`
            : `ID ${escapeHtml(partnerId || 'Unknown')} (${roleText})`;
        
        const previewText = isEn ? '(Click to enter deal room)' : '(คลิกเพื่อเข้าห้องเจรจาสัญญาซื้อขาย)';
        
        html += `
            <div class="chat-item ${isActive}" id="chat-item-${escapeHtml(room.id)}" onclick="selectRoom(${inlineJsArgument(room.id)})">
                <div class="chat-item-header">
                    <span class="chat-item-title">${pinIcon}${titleText}</span>
                    <div style="display:flex;align-items:center;gap:5px;flex-shrink:0" onclick="event.stopPropagation()">
                        <button class="btn-deal-menu" onclick="openDealMenu(event,${inlineJsArgument(room.id)})" title="Option">
                            <i class="fa-solid fa-ellipsis"></i>
                        </button>
                    </div>
                </div>
                <div class="chat-item-preview">${previewText}</div>
            </div>
        `;
    });
    listDiv.innerHTML = html;
}

function openDealMenu(e, roomId) {
    e.stopPropagation();
    document.querySelectorAll('.deal-context-menu').forEach(m => m.remove());
    
    const isPinned = state.pinnedRooms.includes(roomId);
    const isArchived = state.archivedRooms.includes(roomId);
    const isClosed = state.closedRooms.includes(roomId);
    const room = state.rooms.find(r => r.id === roomId);
    if (!room || ![room.buyerId, room.sellerId].includes(state.loggedInUser?.id)) {
        showToast('บัญชีนี้ไม่มีสิทธิ์จัดการดีลนี้', 'error');
        return;
    }
    const canClose = room && room.escrowStatus === 'released';
    
    const menu = document.createElement('div');
    menu.className = 'deal-context-menu';
    menu.innerHTML = `
        <div class="deal-menu-item" onclick="openRenamePartnerModal(${inlineJsArgument(roomId)})">
            <i class="fa-solid fa-pen-to-square"></i> Rename
        </div>
        <div class="deal-menu-item" onclick="togglePinRoom(${inlineJsArgument(roomId)})">
            <i class="fa-solid fa-thumbtack"></i> ${isPinned ? 'Unpin' : 'Pin'}
        </div>
        <div class="deal-menu-item deal-menu-archive" onclick="toggleArchiveRoom(${inlineJsArgument(roomId)})">
            <i class="fa-solid fa-box-archive"></i> ${isArchived ? 'Unarchive' : 'Archive'}
        </div>
        <div class="deal-menu-sep"></div>
        ${isFirebaseEnabled ? `
        <div class="deal-menu-item deal-menu-close deal-menu-disabled" aria-disabled="true" title="ดีลและหลักฐานบนคลาวด์ต้องเก็บไว้ตรวจสอบ">
            <i class="fa-solid fa-lock"></i> ลบดีลไม่ได้ (ข้อมูลบนคลาวด์)
        </div>` : `
        <div class="deal-menu-item deal-menu-close" onclick="deleteRoom(${inlineJsArgument(roomId)})">
            <i class="fa-solid fa-trash"></i> ลบดีลจำลอง
        </div>`}
    `;
    
    const btn = e.currentTarget;
    const rect = btn.getBoundingClientRect();
    menu.style.cssText = `position:fixed;top:${rect.bottom+4}px;right:${window.innerWidth - rect.right}px;z-index:9999;`;
    document.body.appendChild(menu);
    
    setTimeout(() => document.addEventListener('click', () => menu.remove(), { once: true }), 10);
}

function closeDeal(roomId) {
    document.querySelectorAll('.deal-context-menu').forEach(m => m.remove());
    if (isFirebaseEnabled) {
        showToast('ยังปิดดีลบนคลาวด์ไม่ได้ สถานะดีลต้องยืนยันโดยเซิร์ฟเวอร์', 'error');
        return;
    }
    const room = state.rooms.find(r => r.id === roomId);
    if (!room || room.escrowStatus !== 'released') {
        showToast('ปิดได้เฉพาะดีลที่มีสถานะจบแล้ว', 'error');
        return;
    }
    state.closedRooms.push(roomId);
    if (state.loggedInUser) {
        localStorage.setItem(`flixo_closed_rooms_${state.loggedInUser.id}`, JSON.stringify(state.closedRooms));
    }
    // Auto-archive
    if (!state.archivedRooms.includes(roomId)) {
        state.archivedRooms.push(roomId);
        if (state.loggedInUser) {
            localStorage.setItem(`flixo_archived_rooms_${state.loggedInUser.id}`, JSON.stringify(state.archivedRooms));
        }
    }
    if (state.activeRoomId === roomId) state.activeRoomId = null;
    
    const closeMsg = {
        id: `close-${Date.now()}`,
        senderId: 'SYSTEM',
        text: '✅ ดีลนี้เสร็จสิ้นแล้ว ขอบคุณที่ใช้บริการ FLIXO Escrow',
        timestamp: Date.now(),
        type: 'system_close'
    };
    state.activeRoomMessages.push(closeMsg);
    renderDealsSidebar();
    updateViews();
    showToast('ปิดดีลจำลองแล้ว ประวัติแชทยังคงอยู่ในเครื่องนี้', 'success');
}

function getNickname(roomId) {
    try {
        const uid = state.loggedInUser ? state.loggedInUser.id : 'guest';
        const key = 'flixo_nicknames';
        const all = JSON.parse(localStorage.getItem(key) || '{}');
        return (all[uid] && all[uid][roomId]) ? all[uid][roomId] : null;
    } catch(e) { return null; }
}

function setRoomNickname(roomId) {
    document.querySelectorAll('.deal-context-menu').forEach(m => m.remove());
    const current = getNickname(roomId) || '';
    const name = prompt('ตั้งชื่ออ้างอิงสำหรับห้องนี้ (เฉพาะคุณที่เห็น):', current);
    if (name === null) return;
    try {
        const uid = state.loggedInUser.id;
        const key = 'flixo_nicknames';
        const all = JSON.parse(localStorage.getItem(key) || '{}');
        if (!all[uid]) all[uid] = {};
        if (name.trim() === '') {
            delete all[uid][roomId];
            showToast('ลบชื่ออ้างอิงแล้ว', 'success');
        } else {
            all[uid][roomId] = name.trim().slice(0, 30);
            showToast(`ตั้งชื่อ “${name.trim()}” เรียบร้อย`, 'success');
        }
        localStorage.setItem(key, JSON.stringify(all));
        renderDealsSidebar();
    } catch(e) { showToast('บันทึกชื่อไม่สำเร็จ', 'error'); }
}

function togglePinRoom(roomId) {
    document.querySelectorAll('.deal-context-menu').forEach(m => m.remove());
    if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
        showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนปักหมุดดีล', 'error');
        return;
    }
    const room = state.rooms.find(r => r.id === roomId);
    if (!room) {
        showToast('ไม่พบดีลนี้แล้ว กรุณาโหลดรายการใหม่', 'warning');
        return;
    }
    if (![room.buyerId, room.sellerId].includes(state.loggedInUser?.id)) {
        showToast('บัญชีนี้ไม่มีสิทธิ์ปักหมุดดีลนี้', 'error');
        return;
    }
    const idx = state.pinnedRooms.indexOf(roomId);
    const nextPinnedRooms = idx > -1
        ? state.pinnedRooms.filter(id => id !== roomId)
        : [...state.pinnedRooms, roomId];
    try {
        localStorage.setItem(`flixo_pinned_rooms_${state.loggedInUser.id}`, JSON.stringify(nextPinnedRooms));
    } catch (_) {
        showToast('บันทึกการปักหมุดไม่ได้ กรุณาตรวจพื้นที่เก็บข้อมูลของเบราว์เซอร์', 'error');
        return;
    }
    state.pinnedRooms = nextPinnedRooms;
    renderDealsSidebar();
    showToast(idx > -1 ? 'ยกเลิกปักหมุดแล้ว' : 'ปักหมุดดีลเรียบร้อยแล้ว ✔', 'success');
}

function toggleArchiveRoom(roomId) {
    document.querySelectorAll('.deal-context-menu').forEach(m => m.remove());
    if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
        showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนจัดการดีล', 'error');
        return;
    }
    const room = state.rooms.find(r => r.id === roomId);
    if (!room) {
        showToast('ไม่พบดีลนี้แล้ว กรุณาโหลดรายการใหม่', 'warning');
        return;
    }
    if (![room.buyerId, room.sellerId].includes(state.loggedInUser?.id)) {
        showToast('บัญชีนี้ไม่มีสิทธิ์เก็บหรือเปิดดีลนี้', 'error');
        return;
    }
    const idx = state.archivedRooms.indexOf(roomId);
    let successMessage;
    if (idx > -1) {
        state.archivedRooms.splice(idx, 1);
        state.showArchived = false;
        selectRoom(roomId);
        const completed = room.status === 'closed' || room.escrowStatus === 'released' || state.closedRooms.includes(roomId);
        successMessage = completed ? 'นำดีลกลับมาแล้ว ดูประวัติแชทได้ แต่ส่งข้อความเพิ่มไม่ได้' : 'นำดีลกลับมาแล้ว เปิดแชทต่อได้';
    } else {
        state.archivedRooms.push(roomId);
        if (state.activeRoomId === roomId) {
            state.activeRoomId = null;
            state.activeRoomMessages = [];
            chatMessageListenerRequest++;
            if (activeUnsubscribers.messages) {
                activeUnsubscribers.messages();
                activeUnsubscribers.messages = null;
            }
            showMobileDealList();
        }
        renderDealsSidebar();
        updateViews();
        successMessage = 'เก็บดีลเรียบร้อยแล้ว (ประวัติแชทยังคงอยู่)';
    }
    if (state.loggedInUser) {
        try {
            localStorage.setItem(`flixo_archived_rooms_${state.loggedInUser.id}`, JSON.stringify(state.archivedRooms));
        } catch (_) {
            showToast('บันทึกรายการเก็บดีลไม่ได้ การเปลี่ยนแปลงนี้อาจหายเมื่อเปิดหน้าใหม่', 'warning');
            return;
        }
    }
    showToast(successMessage, 'success');
}

function toggleShowArchived() {
    state.showArchived = !state.showArchived;
    renderDealsSidebar();
}

// ===== BELL NOTIFICATION =====
function playBellSound() {
    try {
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const times = [0, 0.18, 0.36];
        const freqs = [880, 1100, 880];
        times.forEach((t, i) => {
            const osc = ctx.createOscillator();
            const gain = ctx.createGain();
            const distortion = ctx.createWaveShaper();
            
            // Add crunch/buzz effect
            const curve = new Float32Array(256);
            for (let j = 0; j < 256; j++) {
                const x = (j * 2) / 256 - 1;
                curve[j] = (Math.PI + 400) * x / (Math.PI + 400 * Math.abs(x));
            }
            distortion.curve = curve;
            
            osc.connect(distortion);
            distortion.connect(gain);
            gain.connect(ctx.destination);
            
            osc.type = 'sawtooth';
            osc.frequency.value = freqs[i];
            gain.gain.setValueAtTime(0.7, ctx.currentTime + t);
            gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.15);
            osc.start(ctx.currentTime + t);
            osc.stop(ctx.currentTime + t + 0.15);
        });
    } catch(e) { console.warn('Audio not supported'); }
}

let bellSendingKey = null;
async function sendNotifBell() {
    const activeRoom = state.rooms.find(r => r.id === state.activeRoomId);
    const sessionUser = state.loggedInUser;
    if (!activeRoom || !sessionUser || ![activeRoom.buyerId, activeRoom.sellerId].includes(sessionUser.id)) return;
    if (isFirebaseEnabled && chatMessagesLoadState !== 'ready') {
        showToast('รอโหลดประวัติแชทให้สำเร็จก่อนส่งข้อความ', 'warning');
        return;
    }
    if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
        showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนส่งข้อความ', 'error');
        return;
    }
    const roomId = activeRoom.id;
    const sendKey = `${sessionUser.id}:${roomId}`;
    const quotaKey = sendKey;
    if (bellSendingKey) return;
    const bannedUntil = Number(localStorage.getItem(`flixo_chat_banned_until_${sessionUser.id}_${roomId}`)) || 0;
    if (activeRoom.status === 'closed' || activeRoom.escrowStatus === 'released' || state.closedRooms.includes(roomId) || Date.now() < bannedUntil) {
        showToast('ห้องนี้ส่งสัญญาณไม่ได้ กรุณาตรวจสอบสถานะดีลหรือการระงับแชท', 'warning');
        return;
    }
    const now = Date.now();
    const windowMs = 2 * 60 * 1000; // 2 minutes
    const maxClicks = 3;
    
    if (!state.notifTimestamps[quotaKey]) state.notifTimestamps[quotaKey] = [];
    
    // Remove timestamps older than 2 minutes
    state.notifTimestamps[quotaKey] = state.notifTimestamps[quotaKey].filter(t => now - t < windowMs);
    
    if (state.notifTimestamps[quotaKey].length >= maxClicks) {
        const oldest = state.notifTimestamps[quotaKey][0];
        const waitSec = Math.ceil((windowMs - (now - oldest)) / 1000);
        const waitMin = Math.ceil(waitSec / 60);
        showToast(`ส่งข้อความกระดิ่งได้สูงสุด 3 ครั้งแล้ว รอ ${waitSec < 60 ? waitSec + ' วินาที' : waitMin + ' นาที'}`, 'error');
        return;
    }
    
    const bellMsg = {
        id: `bell-${now}`,
        senderId: sessionUser.id,
        senderName: sessionUser.name,
        text: '🔔 ขอให้อีกฝ่ายตอบกลับในแชท',
        timestamp: now,
        type: 'bell'
    };
    
    const btn = document.getElementById('btn-bell-notify');
    bellSendingKey = sendKey;
    if (btn) {
        btn.disabled = true;
        btn.title = 'กำลังส่งข้อความกระดิ่ง…';
        btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
    }
    try {
        if (isFirebaseEnabled) {
            if (!db) throw new Error('Firestore unavailable');
            await db.collection('rooms').doc(roomId).collection('messages').add(bellMsg);
        } else {
            state.activeRoomMessages.push(bellMsg);
            updateViews();
        }
        state.notifTimestamps[quotaKey].push(Date.now());
        if (state.loggedInUser === sessionUser && state.activeRoomId === roomId) {
            playBellSound();
            if (btn) {
                btn.classList.add('bell-ringing');
                setTimeout(() => btn.classList.remove('bell-ringing'), 600);
            }
            showToast(`ส่งข้อความกระดิ่งในแชทแล้ว เหลืออีก ${maxClicks - state.notifTimestamps[quotaKey].length} ครั้งใน 2 นาที`, 'success');
        }
    } catch (err) {
        console.error('Sending bell failed:', err);
        if (state.loggedInUser === sessionUser && state.activeRoomId === roomId) {
            showToast('ส่งข้อความกระดิ่งไม่สำเร็จ กรุณาลองอีกครั้ง', 'error');
        }
    } finally {
        bellSendingKey = null;
        if (state.loggedInUser === sessionUser && state.activeRoomId === roomId && btn) {
            applyChatComposerState(state.rooms.find(r => r.id === roomId) || activeRoom, sessionUser.id);
        }
    }
}

function selectRoom(id) {
    const room = state.rooms.find(r => r.id === id);
    if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
        showToast('กรุณาเข้าสู่ระบบอีกครั้งก่อนเปิดดีล', 'warning');
        return;
    }
    if (!room || !state.loggedInUser || (room.buyerId !== state.loggedInUser.id && room.sellerId !== state.loggedInUser.id)) {
        showToast('บัญชีนี้ไม่มีสิทธิ์เปิดดีลนี้', 'warning');
        return;
    }
    clearPendingSearchedDeal();
    searchedDealOpenError = '';
    state.activeRoomId = id;
    document.getElementById('panel-deals').classList.add('mobile-room-open');
    updateViews();
    if (window.matchMedia('(max-width: 600px)').matches) {
        document.getElementById('panel-deals').scrollIntoView({ block: 'start' });
    }
}

function showMobileDealList() {
    document.getElementById('panel-deals').classList.remove('mobile-room-open');
}

function showMobileDealDetails() {
    const details = document.getElementById('active-details-panel');
    if (details && details.style.display !== 'none') {
        details.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
}

function applyChatComposerState(room, userId) {
    const banKey = `flixo_chat_banned_until_${userId}_${room.id}`;
    const bannedUntil = Number(localStorage.getItem(banKey)) || 0;
    const isBanned = Date.now() < bannedUntil;
    const isCompleted = room.escrowStatus === 'released' || room.status === 'closed' || state.closedRooms.includes(room.id);
    const isParticipant = room.buyerId === userId || room.sellerId === userId;
    const historyUnavailable = isFirebaseEnabled && chatMessagesLoadState !== 'ready';
    const disabled = !isParticipant || isBanned || isCompleted || historyUnavailable;
    const preparingImage = chatImagePreparingKey === `${userId}:${room.id}`;
    const sendingHere = chatMessageSendingKey === `${userId}:${room.id}`;
    const sendingElsewhere = chatMessageSending && !sendingHere;
    const chatInput = document.getElementById('active-chat-input');
    const status = document.getElementById('chat-compose-status');
    const reason = !isParticipant ? 'บัญชีนี้ไม่มีสิทธิ์ส่งข้อความในดีลนี้' : isCompleted ? 'ดีลนี้เสร็จสมบูรณ์แล้ว ส่งข้อความเพิ่มไม่ได้' : isBanned ? 'ห้องแชทนี้ถูกระงับชั่วคราว' : historyUnavailable ? (chatMessagesLoadState === 'loading' ? 'กำลังโหลดประวัติแชท กรุณารอสักครู่' : 'โหลดประวัติแชทไม่สำเร็จ กดลองใหม่ในพื้นที่ข้อความ') : '';
    if (chatInput) {
        chatInput.disabled = disabled || sendingHere;
        chatInput.placeholder = reason || 'พิมพ์ข้อความเจรจา...';
        if (!isParticipant || isBanned || isCompleted) chatInput.value = '';
    }
    const sendButton = document.querySelector('.chat-input-area button.btn-primary');
    if (sendButton) sendButton.disabled = disabled || preparingImage || chatMessageSending;
    const bellButton = document.getElementById('btn-bell-notify');
    if (bellButton) {
        const bellPending = bellSendingKey === `${userId}:${room.id}`;
        bellButton.disabled = disabled || bellPending;
        bellButton.title = bellPending ? 'กำลังส่งข้อความกระดิ่ง…' : 'ส่งข้อความกระดิ่งในแชท (3 ครั้ง/2 นาที)';
        bellButton.innerHTML = bellPending ? '<i class="fa-solid fa-spinner fa-spin"></i>' : '<i class="fa-solid fa-bell"></i>';
    }
    for (const element of [document.getElementById('btn-chat-img-upload'), document.getElementById('chat-img-file-input')]) {
        if (element) element.disabled = disabled || sendingHere;
    }
    if (status) status.textContent = reason || (sendingHere ? 'กำลังส่งข้อความ…' : sendingElsewhere ? 'กำลังส่งข้อความในอีกห้อง รอสักครู่' : preparingImage ? 'กำลังเตรียมรูปภาพ…' : '');
}

const chatDrafts = new Map();
let renderedChatDraftKey = null;
function restoreChatDraftForRoom(room) {
    const nextKey = room && state.loggedInUser ? `${state.loggedInUser.id}:${room.id}` : null;
    if (nextKey === renderedChatDraftKey) return;
    if (renderedChatDraftKey !== null && typeof removeProductImage === 'function') removeProductImage();
    if (typeof clearShipEvidence === 'function') clearShipEvidence();
    if (typeof clearReceiptEvidence === 'function') clearReceiptEvidence();
    if (typeof clearDisputeEvidence === 'function') clearDisputeEvidence();
    const input = document.getElementById('active-chat-input');
    if (renderedChatDraftKey) {
        chatDrafts.set(renderedChatDraftKey, {
            text: input ? input.value : '',
            image: window.pendingChatImageBase64 || null,
            fileName: document.getElementById('chat-img-file-name')?.textContent || ''
        });
    }
    renderedChatDraftKey = nextKey;
    if (input) input.value = '';
    removeChatPendingImage();
    const draft = nextKey ? chatDrafts.get(nextKey) : null;
    if (!draft) return;
    if (input) input.value = draft.text;
    if (draft.image) {
        window.pendingChatImageBase64 = draft.image;
        const preview = document.getElementById('chat-img-preview-bar');
        const thumb = document.getElementById('chat-img-preview-thumb');
        const name = document.getElementById('chat-img-file-name');
        if (preview) preview.style.display = 'flex';
        if (thumb) thumb.src = draft.image;
        if (name) name.textContent = draft.fileName;
    }
}

function renderDealChatWindow() {
    const activeRoom = state.rooms.find(r => r.id === state.activeRoomId);
    const canViewRoom = activeRoom && state.loggedInUser && [activeRoom.buyerId, activeRoom.sellerId].includes(state.loggedInUser.id);
    restoreChatDraftForRoom(canViewRoom ? activeRoom : null);
    
    const chatTitle = document.getElementById('active-room-title');
    const chatSubtitle = document.getElementById('active-room-subtitle');
    const badgeContainer = document.getElementById('active-escrow-badge-container');
    const chatMessages = document.getElementById('active-chat-messages');
    const inputArea = document.getElementById('active-input-area');
    const detailsPanel = document.getElementById('active-details-panel');
    
    if (!activeRoom) {
        inputArea.style.display = 'none';
        detailsPanel.style.display = 'none';
        const header = document.getElementById('user-chat-header');
        if (header) header.style.display = 'none';
        
        const isEn = currentAppLang === 'en';
        chatMessages.innerHTML = `
            <div class="empty-state" style="display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100%; min-height: 420px; padding: 40px 24px; text-align: center;">
                <div style="width: 84px; height: 84px; border-radius: 50%; background: rgba(56, 189, 248, 0.08); border: 1px solid var(--border); display: flex; align-items: center; justify-content: center; font-size: 36px; color: #0284c7; margin-bottom: 20px; box-shadow: 0 4px 20px rgba(0,0,0,0.06);">
                    <i class="fa-solid fa-comments"></i>
                </div>
                <h3 style="font-size: 18px; font-weight: 600; color: var(--text-main); margin-bottom: 8px;">
                    ${isEn ? 'Select a Deal to Start Chatting' : 'เลือกดีลเพื่อเริ่มต้นเจรจาซื้อขาย'}
                </h3>
                <p style="font-size: 13.5px; color: var(--text-muted); max-width: 400px; line-height: 1.6; margin: 0;">
                    ${isEn ? 'Select a deal to view proposals and messages. Real payments are not available.' : 'เลือกดีลจากเมนูเพื่อดูข้อเสนอและข้อความ ยังไม่เปิดชำระเงินจริง'}
                </p>
            </div>
        `;
        return;
    }
    if (!canViewRoom) {
        inputArea.style.display = 'none';
        detailsPanel.style.display = 'none';
        const header = document.getElementById('user-chat-header');
        if (header) header.style.display = 'none';
        chatMessages.innerHTML = '<div class="empty-state" role="alert">บัญชีนี้ไม่มีสิทธิ์ดูดีลและประวัติแชทนี้</div>';
        return;
    }
    
    const header = document.getElementById('user-chat-header');
    if (header) header.style.display = 'flex';
    
    inputArea.style.display = 'flex';
    detailsPanel.style.display = 'block';
    
    applyChatComposerState(activeRoom, state.loggedInUser.id);
    
    const isBuyer = activeRoom.buyerId === state.loggedInUser.id;
    const partnerId = isBuyer ? activeRoom.sellerId : activeRoom.buyerId;
    const partnerName = isBuyer ? activeRoom.sellerName : activeRoom.buyerName;
    const customNickname = getPartnerNickname(activeRoom.id, partnerId);
    
    const displayPartnerTitle = customNickname 
        ? `<span style="color:var(--primary); font-weight:700;">✏️ ${escapeHtml(customNickname)}</span> <span style="font-size:12px; font-weight:normal; color:var(--text-muted);">(ID: ${escapeHtml(partnerId)})</span>`
        : escapeHtml(partnerName || `ID ${partnerId}`);
    
    chatTitle.innerHTML = `Negotiation with ${displayPartnerTitle} <button class="btn-icon" style="width:24px;height:24px;font-size:12px;display:inline-flex;align-items:center;justify-content:center;margin-left:4px;vertical-align:middle;border-radius:50%;" onclick="openRenamePartnerModal(${inlineJsArgument(activeRoom.id)})" title="เปลี่ยนชื่อตั้งเองสำหรับคู่ค้านี้ (เห็นเฉพาะคุณ)"><i class="fa-solid fa-pen-to-square"></i></button>`;
    chatSubtitle.innerHTML = `Deal ID: <span id="deal-id-text" data-id="${escapeHtml(activeRoom.id)}">***</span> <button class="btn-icon" style="width:24px;height:24px;font-size:12px;display:inline-flex;margin-left:4px;" onclick="const el=document.getElementById('deal-id-text'); if(el.innerText==='***'){el.innerText=el.dataset.id; this.innerHTML='<i class=\\'fa-solid fa-eye-slash\\'></i>';}else{el.innerText='***'; this.innerHTML='<i class=\\'fa-solid fa-eye\\'></i>';}"><i class="fa-solid fa-eye"></i></button> | Buyer ID: ${escapeHtml(activeRoom.buyerId)}`;
    
    let escrowBadgeHtml = '';
    if (activeRoom.escrowStatus === 'held') {
        escrowBadgeHtml = `<span class="badge badge-success"><i class="fa-solid fa-vault"></i> ${isFirebaseEnabled ? 'สถานะ Hold (ยังไม่ยืนยันจากผู้ให้บริการ)' : 'กักยอดจำลอง (ไม่มีเงินจริง)'}</span>`;
    } else if (activeRoom.escrowStatus === 'released') {
        escrowBadgeHtml = '<span class="badge badge-success bg-teal"><i class="fa-solid fa-check"></i> ดีลเสร็จสมบูรณ์ (Released)</span>';
    } else if (activeRoom.escrowStatus === 'suspended') {
        escrowBadgeHtml = '<span class="badge bg-red"><i class="fa-solid fa-triangle-exclamation"></i> ดีลมีข้อพิพาท (Suspended)</span>';
    } else {
        escrowBadgeHtml = '<span class="badge badge-outline">ยังไม่เริ่มชำระเงิน</span>';
    }
    badgeContainer.innerHTML = escrowBadgeHtml;
    
    // Render Right side Action panel
    const rightPanelTitle = document.getElementById('right-panel-title');
    const buyerPanel = document.getElementById('role-buyer-control');
    const sellerPanel = document.getElementById('role-seller-control');
    
    if (isBuyer) {
        rightPanelTitle.innerHTML = '<i class="fa-solid fa-circle-info"></i> Status';
        sellerPanel.style.display = 'none';
        buyerPanel.style.display = 'block';
        
        const statusText = document.getElementById('user-escrow-status-text');
        const escrowPrice = document.getElementById('user-escrow-price');
        const moneyState = document.getElementById('user-escrow-money-state');
        const actionContainer = document.getElementById('user-escrow-actions');
        const infoCard = document.getElementById('user-escrow-info-card');
        
        if (activeRoom.escrowAmount > 0) {
            if (infoCard) infoCard.style.display = 'flex';
            if (escrowPrice) escrowPrice.innerText = `฿${activeRoom.escrowAmount.toLocaleString()}`;
            
            if (activeRoom.escrowStatus === 'held') {
                if (moneyState) moneyState.innerHTML = `<i class="fa-solid fa-circle-check" style="color:var(--success);"></i> ${isFirebaseEnabled ? 'สถานะ Hold ยังไม่ยืนยันจากผู้ให้บริการ' : 'กักยอดจำลอง ไม่มีเงินจริง'}`;
                actionContainer.innerHTML = `
                    <input type="file" id="receipt-evidence-file-input" accept="image/jpeg,image/jpg,image/png" style="display:none" onchange="handleReceiptEvidenceSelect(event)">
                    <div id="receipt-evidence-preview-wrap" style="display:none; margin-bottom:8px; text-align:center;">
                        <img id="receipt-evidence-preview-img" style="max-width:140px;max-height:140px;border-radius:8px;object-fit:cover;">
                    </div>
                    <button class="btn-success btn-block" id="btn-confirm-receipt" onclick="triggerConfirmReceiptFlow(${inlineJsArgument(activeRoom.id)})" ${isFirebaseEnabled ? 'disabled title="ยังไม่มีระบบตรวจยอดและโอนจากผู้ให้บริการ"' : ''}>
                        <i class="fa-solid fa-camera"></i> <span id="confirm-receipt-btn-label">${isFirebaseEnabled ? 'ยังไม่เปิดยืนยันรับสินค้า' : 'แนบภาพสินค้าและจบดีลจำลอง'}</span>
                    </button>
                    <button class="btn-danger btn-block mt-8" onclick="triggerOpenDisputeModal(${inlineJsArgument(activeRoom.id)})" style="border-radius: var(--radius-sm); padding: 9px; font-size: 13px; font-weight: 500;">
                        <i class="fa-solid fa-triangle-exclamation"></i> แจ้งโดนโกง (เปิดข้อพิพาท)
                    </button>
                `;
            } else if (activeRoom.escrowStatus === 'released') {
                if (moneyState) moneyState.innerHTML = '<i class="fa-solid fa-circle-check" style="color:var(--success);"></i> สถานะจบดีล ยังไม่มีหลักฐานการโอนจากผู้ให้บริการ';
                actionContainer.innerHTML = `<div class="alert-box alert-success text-center">${isFirebaseEnabled ? 'สถานะดีลปิด รอตรวจสอบจากระบบที่เชื่อถือได้' : 'จบดีลจำลอง ไม่มีการโอนเงินจริง'}</div>`;
            } else if (activeRoom.escrowStatus === 'suspended') {
                if (moneyState) moneyState.innerHTML = '<i class="fa-solid fa-triangle-exclamation" style="color:var(--danger);"></i> ดีลมีข้อพิพาท ยังไม่ยืนยันยอดเงินจริง';
                actionContainer.innerHTML = `<div class="alert-box alert-warning text-center">อยู่ระหว่างการพิจารณาจาก Admin</div>`;
            } else {
                if (infoCard) infoCard.style.display = 'none';
                actionContainer.innerHTML = `<p class="text-muted font-11 text-center">รอผู้ขายสร้างรายการใบเสนอราคาในห้องแชท เพื่อเปิดหน้าต่างจ่ายเงิน</p>`;
            }
        } else {
            if (infoCard) infoCard.style.display = 'none';
            actionContainer.innerHTML = `<p class="text-muted font-11 text-center">รอผู้ขายสร้างรายการใบเสนอราคาในห้องแชท เพื่อเปิดหน้าต่างจ่ายเงิน</p>`;
        }
    } else {
        rightPanelTitle.innerHTML = '<i class="fa-solid fa-circle-info"></i> Status';
        buyerPanel.style.display = 'none';
        sellerPanel.style.display = 'block';

        // Setup Seller Escrow Panel
        const sellerEscrowCard = document.getElementById('seller-escrow-info-card');
        const sellerEscrowPrice = document.getElementById('seller-escrow-price');
        const sellerMoneyState = document.getElementById('seller-escrow-money-state');
        const sellerActionContainer = document.getElementById('seller-escrow-actions');
        const userCartCard = document.getElementById('user-cart-card');
        
        if (activeRoom.escrowAmount > 0) {
            if (sellerEscrowCard) sellerEscrowCard.style.display = 'flex';
            if (sellerEscrowPrice) sellerEscrowPrice.innerText = `฿${activeRoom.escrowAmount.toLocaleString()}`;
            
            if (activeRoom.escrowStatus === 'held') {
                if (sellerMoneyState) sellerMoneyState.innerHTML = `<i class="fa-solid fa-circle-check" style="color:var(--success);"></i> ${isFirebaseEnabled ? 'สถานะ Hold ยังไม่ยืนยันจากผู้ให้บริการ' : 'กักยอดจำลอง ไม่มีเงินจริง'}`;
                if (sellerActionContainer) {
                    sellerActionContainer.innerHTML = `
                        ${isFirebaseEnabled ? '<div class="alert-box alert-warning">ยังแจ้งจัดส่งไม่ได้: ไม่มีการยืนยันรับชำระจากผู้ให้บริการ</div>' : ''}
                        <button class="btn-danger btn-block" onclick="triggerOpenDisputeModal(${inlineJsArgument(activeRoom.id)})" style="border-radius: var(--radius-sm); padding: 9px; font-size: 13px; font-weight: 500;">
                            <i class="fa-solid fa-triangle-exclamation"></i> แจ้งโดนโกง (เปิดข้อพิพาท)
                        </button>
                    `;
                }
            } else if (activeRoom.escrowStatus === 'released') {
                if (sellerMoneyState) sellerMoneyState.innerHTML = '<i class="fa-solid fa-circle-check" style="color:var(--success);"></i> สถานะจบดีล ยังไม่มีหลักฐานการโอนจากผู้ให้บริการ';
                if (sellerActionContainer) sellerActionContainer.innerHTML = `<div class="alert-box alert-success text-center">${isFirebaseEnabled ? 'สถานะดีลปิด รอตรวจสอบจากระบบที่เชื่อถือได้' : 'จบดีลจำลอง ไม่มีการโอนเงินจริง'}</div>`;
            } else if (activeRoom.escrowStatus === 'suspended') {
                if (sellerMoneyState) sellerMoneyState.innerHTML = '<i class="fa-solid fa-triangle-exclamation" style="color:var(--danger);"></i> ดีลมีข้อพิพาท ยังไม่ยืนยันยอดเงินจริง';
                if (sellerActionContainer) sellerActionContainer.innerHTML = `<div class="alert-box alert-warning text-center">อยู่ระหว่างการพิจารณาจาก Admin</div>`;
            } else {
                if (sellerEscrowCard) sellerEscrowCard.style.display = 'none';
                if (sellerActionContainer) sellerActionContainer.innerHTML = '';
            }
        } else {
            if (sellerEscrowCard) sellerEscrowCard.style.display = 'none';
            if (sellerActionContainer) sellerActionContainer.innerHTML = '';
        }

        // Show tracking number form when buyer has paid and no tracking yet
        const trackingForm = document.getElementById('seller-tracking-form');
        if (trackingForm) {
            trackingForm.style.display = (!isFirebaseEnabled && activeRoom.escrowStatus === 'held' && !activeRoom.trackingNumber) ? 'block' : 'none';
        }

        // Hide product proposal form (ช่องสร้างสินค้า) after payment / active deal
        if (userCartCard) {
            userCartCard.style.display = (activeRoom.escrowStatus === 'none') ? 'block' : 'none';
        }
    }
    
    if (typeof updateProposalUI === 'function') updateProposalUI();
}

// Render active chat messages once fetched/synchronized
function renderActiveChatMessagesUI() {
    const activeRoom = state.rooms.find(r => r.id === state.activeRoomId);
    if (!activeRoom) return;
    if (!state.loggedInUser || (activeRoom.buyerId !== state.loggedInUser.id && activeRoom.sellerId !== state.loggedInUser.id)) {
        state.activeRoomMessages = [];
        renderDealChatWindow();
        return;
    }
    // Message snapshots also resolve the loading/error gate for the composer.
    applyChatComposerState(activeRoom, state.loggedInUser.id);
    
    const isBuyer = activeRoom.buyerId === state.loggedInUser.id;
    const chatMessages = document.getElementById('active-chat-messages');
    if (chatMessagesLoadState === 'loading') {
        chatMessages.innerHTML = '<div class="empty-state" role="status">กำลังโหลดข้อความ…</div>';
        if (typeof updateProposalUI === 'function') updateProposalUI();
        return;
    }
    if (chatMessagesLoadState === 'error') {
        chatMessages.innerHTML = '<div class="empty-state" role="alert">โหลดข้อความไม่สำเร็จ <button type="button" class="btn-secondary btn-sm" onclick="retryActiveChatMessages()">ลองใหม่</button></div>';
        if (typeof updateProposalUI === 'function') updateProposalUI();
        return;
    }
    
    let messagesHtml = '';
    state.activeRoomMessages.forEach(msg => {
        if (!msg || typeof msg !== 'object') {
            messagesHtml += '<div class="empty-state" role="alert">ข้อความนี้แสดงผลไม่ได้ กรุณาลองโหลดแชทใหม่</div>';
            return;
        }
        if (msg.isSystem) {
            let classType = '';
            if (msg.escrowState === 'held') classType = 'held';
            if (msg.escrowState === 'released') classType = 'released';
            if (msg.escrowState === 'suspended') classType = 'suspended';
            
            messagesHtml += `
                <div class="msg-system">
                    <div class="system-alert ${classType}">
                        <i class="fa-solid fa-circle-info"></i>
                        <span>${escapeHtml(msg.text)}</span>
                    </div>
                </div>
            `;
        } else if (msg.isProposal) {
            const prop = msg.proposal;
            if (msg.sender !== activeRoom.sellerId) {
                messagesHtml += '<div class="empty-state" role="alert">ใบเสนอราคานี้ไม่ใช่ข้อความจากผู้ขาย กรุณาให้ผู้ขายส่งข้อเสนอใหม่</div>';
                return;
            }
            if (!prop || typeof prop.name !== 'string' || !prop.name.trim() || typeof prop.desc !== 'string' || !prop.desc.trim() || typeof prop.category !== 'string' || !prop.category.trim() || !Number.isFinite(Number(prop.price)) || Number(prop.price) <= 0 || !Number.isFinite(msg.clientTimestamp) || msg.clientTimestamp <= 0 || (!prop.rejected && !safeChatImageSource(prop.imageBase64))) {
                messagesHtml += '<div class="empty-state" role="alert">ใบเสนอราคานี้ข้อมูลไม่ครบ กรุณาให้ผู้ขายส่งข้อเสนอใหม่</div>';
                return;
            }
            const imgChar = MOCK_PHOTOS.product[prop.imageType] || '📦';
            const encodedRoomId = encodeURIComponent(String(activeRoom.id)).replace(/'/g, '%27');
            const proposalPrice = Number(prop.price);
            const staleDemoProposal = !isFirebaseEnabled && proposalPrice !== activeRoom.escrowAmount;
            
            let btnActionHtml = '';
            if (isBuyer) {
                if (activeRoom.escrowStatus === 'none') {
                    const msgTs = Number(msg.clientTimestamp);
                    const duplicateProposalTime = state.activeRoomMessages.filter(other => other?.sender === activeRoom.sellerId && other.isProposal && other.clientTimestamp === msg.clientTimestamp).length > 1;
                    btnActionHtml = `
                        <div class="proposal-payment-guide" style="margin-top: 6px;">
                            <p class="font-11 text-muted text-center" style="font-size:11px; opacity:0.85; margin-bottom: 6px;"><i class="fa-solid fa-circle-info"></i> ${isFirebaseEnabled ? 'ยังไม่เปิดรับชำระเงินจริง: รอระบบตรวจจากผู้ให้บริการ' : 'โหมดจำลองเท่านั้น ไม่มีการโอนเงินจริง'}</p>
                            ${!prop.rejected ? `
                            <div class="proposal-btn-group" style="display: flex; gap: 8px; align-items: center;">
                                <button class="btn-success btn-sm" style="flex: 2; padding: 8px 12px; font-size: 12px; font-weight: 600; border-radius: var(--radius-sm); display: inline-flex; align-items: center; justify-content: center; gap: 6px;" onclick="openPaymentQR(decodeURIComponent('${encodedRoomId}'), ${proposalPrice})" ${isFirebaseEnabled ? 'disabled title="ยังไม่มีระบบตรวจชำระเงินจากผู้ให้บริการ"' : staleDemoProposal ? 'disabled title="ยอดข้อเสนอนี้ไม่ตรงกับยอดปัจจุบันของดีล"' : ''}>
                                    <i class="fa-solid fa-qrcode"></i> ${isFirebaseEnabled ? 'ยังไม่เปิดรับชำระ' : staleDemoProposal ? 'ข้อเสนอเดิม ดูรายการล่าสุด' : 'ดูการชำระเงินจำลอง'}
                                </button>
                                <button class="btn-outline-danger btn-sm" style="flex: 1; padding: 8px 8px; font-size: 11.5px; font-weight: 500; border-radius: var(--radius-sm); display: inline-flex; align-items: center; justify-content: center; gap: 4px;" onclick="rejectProposal(decodeURIComponent('${encodedRoomId}'), ${msgTs})" title="${duplicateProposalTime ? 'ข้อเสนอมีเวลาอ้างอิงซ้ำ กรุณาโหลดแชทใหม่' : 'ปฏิเสธข้อเสนอนี้'}" ${duplicateProposalTime || proposalRejectingKey === `${activeRoom.id}:${msgTs}` ? 'disabled' : ''}>
                                    <i class="fa-solid fa-xmark"></i> ${duplicateProposalTime ? 'ข้อเสนอซ้ำ โหลดแชทใหม่' : proposalRejectingKey === `${activeRoom.id}:${msgTs}` ? 'กำลังปฏิเสธ…' : 'ปฏิเสธ'}
                                </button>
                            </div>
                            ` : `<div class="alert-box alert-warning mt-5" style="justify-content:center;flex-direction:column;text-align:center;gap:4px;padding:8px 12px;">
                                <i class="fa-solid fa-ban" style="font-size:16px;color:var(--danger);"></i>
                                <strong style="color:var(--danger);font-size:12px;">ยกเลิกข้อเสนอนี้แล้ว</strong>
                                <span class="font-10 text-muted">รอผู้ขายส่งข้อเสนอราคาใหม่</span>
                            </div>`}
                        </div>
                    `;
                } else if (activeRoom.escrowStatus === 'held') {
                    btnActionHtml = `
                        <div class="alert-box alert-info text-center font-10">
                            <i class="fa-solid fa-vault"></i> ${isFirebaseEnabled ? 'สถานะ Hold ยังไม่ยืนยันจากผู้ให้บริการ' : 'กักยอดจำลอง ไม่มีเงินจริง'}
                        </div>
                    `;
                } else if (activeRoom.escrowStatus === 'released') {
                    btnActionHtml = `
                        <div class="alert-box alert-success text-center bg-teal text-white">
                            <i class="fa-solid fa-circle-check"></i> ${isFirebaseEnabled ? 'สถานะปิดดีล ยังไม่ยืนยันการโอน' : 'จบดีลจำลอง ไม่มีการโอนเงินจริง'}
                        </div>
                    `;
                } else if (activeRoom.escrowStatus === 'suspended') {
                    btnActionHtml = `
                        <div class="alert-box alert-danger text-center bg-red text-white">
                            <i class="fa-solid fa-triangle-exclamation"></i> ดีลมีข้อพิพาท ยังไม่ยืนยันยอดเงินจริง
                        </div>
                    `;
                }
            } else {
                btnActionHtml = prop.rejected ? `
                    <div class="alert-box alert-warning text-center" role="status">
                        <i class="fa-solid fa-ban"></i> ผู้ซื้อปฏิเสธข้อเสนอนี้แล้ว${activeRoom.escrowStatus === 'none' ? ' ส่งข้อเสนอใหม่ได้' : ''}
                    </div>
                ` : `
                    <div class="alert-box alert-info text-center">
                        <i class="fa-solid fa-store"></i> ใบเสนอราคาของคุณส่งออกไปแล้ว
                    </div>
                `;
            }
            
            messagesHtml += `
                <div class="msg-row ${msg.sender === state.loggedInUser.id ? 'buyer' : 'seller'}">
                    <div class="cart-proposal">
                        <div class="proposal-banner">
                            <i class="fa-solid fa-cart-shopping"></i> สัญญาซื้อขาย
                        </div>
                        <div class="proposal-item-box">
                            <div class="proposal-img">${imgChar}</div>
                            <div class="proposal-info">
                                <h4>${escapeHtml(prop.name)}</h4>
                                <p>${escapeHtml(prop.desc)}</p>
                                <div class="proposal-price-tag">฿${Number(prop.price).toLocaleString()}</div>
                            </div>
                        </div>
                        <div class="proposal-footer" style="padding: 12px 14px;">
                            <button class="btn-secondary btn-sm" style="width:100%; border-radius: var(--radius-sm); padding: 7px 12px; font-size: 11.5px; font-weight: 500;" onclick="showProposalDetail(decodeURIComponent('${encodeURIComponent(JSON.stringify({name:prop.name,price:prop.price,category:prop.category,desc:prop.desc,imageBase64:prop.imageBase64})).replace(/'/g, '%27')}'))"><i class="fa-solid fa-eye"></i> ดูรายละเอียดสินค้า</button>
                            ${btnActionHtml}
                        </div>
                    </div>
                </div>
            `;
        } else {
            const isSelf = msg.sender === state.loggedInUser.id;
            const imgSrc = safeChatImageSource(msg.imageBase64 || msg.image);
            const imgHtml = imgSrc ? `
                <div class="chat-msg-img-wrap">
                    <img src="${imgSrc}" alt="รูปภาพในแชท" class="chat-msg-img" onclick="openFullImageModal(this.src)" />
                </div>
            ` : '';
            const textHtml = msg.text ? `<p style="margin: 0; word-break: break-word;">${escapeHtml(msg.text)}</p>` : '';
            
            messagesHtml += `
                <div class="msg-row ${isSelf ? 'buyer' : 'seller'}">
                    <div class="msg-bubble">
                        ${imgHtml}
                        ${textHtml}
                        <span class="msg-meta">${escapeHtml(msg.timestamp)}</span>
                    </div>
                </div>
            `;
        }
    });
    
    chatMessages.innerHTML = messagesHtml || '<div class="empty-state" role="status">ยังไม่มีข้อความในดีลนี้ เริ่มพูดคุยหรือตรวจรายละเอียดดีลก่อนทำรายการ</div>';
    chatMessages.scrollTop = chatMessages.scrollHeight;
    
    if (typeof updateProposalUI === 'function') updateProposalUI();
}

let chatImageSelectionRequest = 0;
let chatImagePreparingKey = null;
function handleChatImageSelect(event) {
    const file = event.target.files[0];
    if (!file) return;
    // Choosing a replacement invalidates any older resize callback and removes
    // the old attachment, including when the new file fails validation.
    removeChatPendingImage();
    if (!validateImageFile(file)) return;
    const roomId = state.activeRoomId;
    const userId = state.loggedInUser?.id;
    const request = ++chatImageSelectionRequest;
    chatImagePreparingKey = `${userId}:${roomId}`;
    const room = state.rooms.find(r => r.id === roomId);
    if (room) applyChatComposerState(room, userId);
    
    resizeBase64ImageFromFile(file, function(resizedBase64) {
        if (request !== chatImageSelectionRequest || state.activeRoomId !== roomId || state.loggedInUser?.id !== userId) return;
        chatImagePreparingKey = null;
        window.pendingChatImageBase64 = resizedBase64;
        const previewBar = document.getElementById('chat-img-preview-bar');
        const previewThumb = document.getElementById('chat-img-preview-thumb');
        const fileNameEl = document.getElementById('chat-img-file-name');
        
        if (previewThumb) previewThumb.src = resizedBase64;
        if (fileNameEl) fileNameEl.innerText = file.name || 'รูปภาพพร้อมส่ง';
        if (previewBar) previewBar.style.display = 'flex';
        if (room) applyChatComposerState(room, userId);
    }, function() {
        if (request !== chatImageSelectionRequest) return;
        chatImagePreparingKey = null;
        showToast('อ่านรูปภาพไม่สำเร็จ กรุณาเลือกรูปใหม่', 'error');
        if (room && state.activeRoomId === roomId) applyChatComposerState(room, userId);
    });
}

function removeChatPendingImage() {
    chatImageSelectionRequest++;
    chatImagePreparingKey = null;
    window.pendingChatImageBase64 = null;
    const previewBar = document.getElementById('chat-img-preview-bar');
    const fileInput = document.getElementById('chat-img-file-input');
    
    if (previewBar) previewBar.style.display = 'none';
    if (fileInput) fileInput.value = '';
    const room = state.rooms.find(r => r.id === state.activeRoomId);
    if (room && !chatMessageSending && state.loggedInUser) applyChatComposerState(room, state.loggedInUser.id);
}

function openFullImageModal(src) {
    const img = document.getElementById('full-image-viewer-src');
    const safeSource = safeChatImageSource(src) || (Object.values(MOCK_PHOTOS.evidence).includes(src) ? src : '');
    if (!safeSource) return;
    if (img) img.src = safeSource;
    openModal('modal-image-viewer');
}

let chatMessageSending = false;
let chatMessageSendingKey = null;
async function sendDealMessage() {
    if (chatMessageSending) {
        showToast('กำลังส่งข้อความก่อนหน้า กรุณารอสักครู่', 'info');
        return;
    }
    if (chatImagePreparingKey === `${state.loggedInUser?.id}:${state.activeRoomId}`) {
        showToast('กำลังเตรียมรูปภาพ กรุณารอสักครู่', 'info');
        return;
    }
    const input = document.getElementById('active-chat-input');
    const sendBtn = document.querySelector('.chat-input-area button.btn-primary');
    const activeRoom = state.rooms.find(r => r.id === state.activeRoomId);
    const sessionUser = state.loggedInUser;
    
    const draftText = input ? input.value : '';
    const text = draftText.trim();
    const pendingImage = window.pendingChatImageBase64 || null;
    
    if (!activeRoom || (!text && !pendingImage) || !sessionUser) return;
    if (isFirebaseEnabled && chatMessagesLoadState !== 'ready') {
        showToast('รอโหลดประวัติแชทให้สำเร็จก่อนส่งข้อความ', 'warning');
        return;
    }
    if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
        showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนส่งข้อความ', 'error');
        return;
    }
    if (![activeRoom.buyerId, activeRoom.sellerId].includes(sessionUser.id)) {
        showToast('บัญชีนี้ไม่มีสิทธิ์ส่งข้อความในดีลนี้', 'error');
        return;
    }
    
    if (activeRoom.escrowStatus === 'released' || activeRoom.status === 'closed' || state.closedRooms.includes(activeRoom.id)) {
        showToast('🔒 ดีลนี้เสร็จสมบูรณ์เรียบร้อยแล้ว ไม่สามารถส่งข้อความได้อีก', 'warning');
        return;
    }
    
    const userId = sessionUser.id;
    // Spec 1.3.1.2.3: the lock applies to this specific chat room, not to the
    // user's chats in general — key it on (user, room) so an offending user
    // can still message their other, unrelated deals.
    const banKey = `flixo_chat_banned_until_${userId}_${activeRoom.id}`;
    const bannedUntil = parseInt(localStorage.getItem(banKey) || '0');

    if (Date.now() < bannedUntil) {
        const minutesLeft = Math.ceil((bannedUntil - Date.now()) / 60000);
        showToast(`🚫 ห้องแชทนี้ถูกระงับชั่วคราว เหลือเวลาอีก ${minutesLeft} นาที`, 'error');
        return;
    }

    // Keep the draft and attachment until Firestore confirms the write.
    chatMessageSending = true;
    chatMessageSendingKey = `${userId}:${activeRoom.id}`;
    const originalBtnHtml = sendBtn ? sendBtn.innerHTML : '';
    const status = document.getElementById('chat-compose-status');
    const imageButton = document.getElementById('btn-chat-img-upload');
    if (status) status.textContent = 'กำลังส่งข้อความ…';
    if (input) input.disabled = true;
    if (imageButton) imageButton.disabled = true;
    if (sendBtn) {
        sendBtn.disabled = true;
        sendBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
    }
    let sendFailed = false;
    
    try {
        if (text && !(await checkMessageFilter(text))) {
            if (state.loggedInUser === sessionUser && state.activeRoomId === activeRoom.id &&
                (!isFirebaseEnabled || (auth?.currentUser && !auth.currentUser.isAnonymous && auth.currentUser.uid === state.sessionAuthUid))) {
                handleChatWarning(activeRoom.id);
            }
            return;
        }
        if (state.loggedInUser !== sessionUser || state.activeRoomId !== activeRoom.id) return;
        if (isFirebaseEnabled && chatMessagesLoadState !== 'ready') {
            showToast('รอโหลดประวัติแชทให้สำเร็จก่อนส่งข้อความ', 'warning');
            return;
        }
        if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
            showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนส่งข้อความ', 'error');
            return;
        }
        const currentRoom = state.rooms.find(r => r.id === activeRoom.id);
        if (!currentRoom || ![currentRoom.buyerId, currentRoom.sellerId].includes(userId)) {
            showToast('บัญชีนี้ไม่มีสิทธิ์ส่งข้อความในดีลนี้', 'error');
            return;
        }
        if (currentRoom.escrowStatus === 'released' || currentRoom.status === 'closed' || state.closedRooms.includes(activeRoom.id)) {
            showToast('ดีลนี้ปิดแล้ว ส่งข้อความเพิ่มไม่ได้', 'warning');
            return;
        }
        const newMsg = {
        sender: userId,
        text: text,
        imageBase64: pendingImage,
        timestamp: getFormattedTime(),
        clientTimestamp: Date.now() // Sort key client-side
        };
        if (isFirebaseEnabled) {
            if (!db) throw new Error('Firestore unavailable');
            await db.collection('rooms').doc(activeRoom.id).collection('messages').add({
                ...newMsg,
                serverTimestamp: firebase.firestore.FieldValue.serverTimestamp()
            });
        } else {
            activeRoom.messages.push(newMsg);
            state.activeRoomMessages = activeRoom.messages;
            renderActiveChatMessagesUI();
            setTimeout(() => handleAutoResponseSimulation(activeRoom, text || 'แนบรูปภาพ', userId), 1500);
        }
        if (state.activeRoomId === activeRoom.id && state.loggedInUser === sessionUser && input?.value === draftText && window.pendingChatImageBase64 === pendingImage) {
            if (input) input.value = '';
            removeChatPendingImage();
        }
        const draftKey = `${userId}:${activeRoom.id}`;
        const storedDraft = chatDrafts.get(draftKey);
        if (storedDraft?.text === draftText && storedDraft.image === pendingImage) chatDrafts.delete(draftKey);
    } catch (err) {
        console.error('Sending message failed:', err);
        sendFailed = true;
    } finally {
        chatMessageSending = false;
        chatMessageSendingKey = null;
        if (sendBtn) sendBtn.innerHTML = originalBtnHtml;
        const visibleRoom = state.rooms.find(r => r.id === state.activeRoomId);
        if (visibleRoom && state.loggedInUser) applyChatComposerState(visibleRoom, state.loggedInUser.id);
        if (state.activeRoomId === activeRoom.id && state.loggedInUser === sessionUser) {
            if (sendFailed) {
                if (status) status.textContent = 'ส่งไม่สำเร็จ ข้อความและรูปยังอยู่ กดส่งอีกครั้ง';
                showToast('ส่งข้อความไม่สำเร็จ ข้อความและรูปยังอยู่ กรุณาลองอีกครั้ง', 'error');
            }
        }
    }
}

function handleAutoResponseSimulation(room, text, senderId) {
    if (state.loggedInUser?.id !== senderId || state.activeRoomId !== room.id) return;
    if (!state.rooms.includes(room) || state.deletedRooms.includes(room.id)) return;
    if (room.status === 'closed' || room.escrowStatus === 'released' || state.closedRooms.includes(room.id)) return;
    const isBuyer = room.buyerId === senderId;
    
    if (text.toLowerCase().includes('ช่วย') || text.toLowerCase().includes('บอท') || text.includes('bot')) {
        simulateChatbotResponse(room, 'ระบบป้องกันภัยของ FLIXO ยินดีต้อนรับ! นี่คือโหมดจำลอง ไม่มีการรับ กัก หรือปล่อยเงินจริง กรุณาตรวจสอบข้อมูลคู่ค้าและหลักฐานก่อนทำรายการ');
        return;
    }
    
    if (isBuyer) {
        if (text.includes('เท่าไหร่') || text.includes('ราคา')) {
            simulateChatbotResponse(room, 'ตัวอย่างการเจรจาราคา: ให้ผู้ขายส่งข้อเสนอผ่านปุ่มในห้องแชท');
        } else if (text.includes('โอนแล้ว') || text.includes('จ่ายแล้ว')) {
            simulateChatbotResponse(room, 'ข้อความว่าโอนแล้วไม่ยืนยันการชำระเงิน โหมดนี้ไม่มีการโอนเงินจริง');
        }
    } else {
        if (text.includes('รหัส') || text.includes('ส่งมอบ') || text.includes('ข้อมูล')) {
            simulateChatbotResponse(room, 'ตัวอย่างการเจรจาส่งมอบ: ตรวจรายละเอียดและหลักฐานในห้องดีลก่อนดำเนินการ');
        }
    }
}

function simulateChatbotResponse(room, text) {
    if (isFirebaseEnabled) return;
    const chatbotMsg = {
        sender: 'system_bot',
        text: `🤖 [ข้อความระบบจำลอง]: ${text}`,
        timestamp: getFormattedTime(),
        clientTimestamp: Date.now()
    };
    room.messages.push(chatbotMsg);
    state.activeRoomMessages = room.messages;
    renderActiveChatMessagesUI();
}

// Seller builds product cart card and posts to active room chat
let proposalSending = false;
async function sendProductProposal() {
    if (proposalSending) return;
    if (productImagePreparingKey === `${state.loggedInUser?.id}:${state.activeRoomId}`) {
        showToast('กำลังเตรียมรูปสินค้า กรุณารอสักครู่', 'info');
        return;
    }
    const activeRoom = state.rooms.find(r => r.id === state.activeRoomId);
    if (!activeRoom) return;
    const sessionUser = state.loggedInUser;
    
    // ROLE CHECK: Only sellers can create product proposals
    const isSeller = activeRoom.sellerId === state.loggedInUser.id;
    if (!isSeller) {
        showToast('❌ เฉพาะผู้ขายเท่านั้นที่สามารถสร้างใบเสนอราคาได้', 'error');
        return;
    }
    if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
        showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนส่งข้อเสนอ', 'error');
        return;
    }
    if (isFirebaseEnabled && chatMessagesLoadState !== 'ready') {
        showToast('รอโหลดประวัติข้อเสนอให้สำเร็จก่อนส่งรายการ', 'warning');
        return;
    }
    if (activeRoom.escrowStatus !== 'none' || activeRoom.status === 'closed' || state.closedRooms.includes(activeRoom.id)) {
        showToast('ดีลนี้ไม่เปิดรับใบเสนอราคาแล้ว', 'warning');
        return;
    }
    
    // MANDATORY KYC VERIFICATION: Everyone must verify KYC except Admins (0830158022 or 0831058022)
    const isAdmin = hasAdminUiAccess();
    if (!isAdmin && state.loggedInUser.kycStatus !== 'verified') {
        alert('ระเบียบความปลอดภัย: สมาชิกทั่วไปทุกคนต้องผ่านการยืนยันตัวตน (e-KYC) ให้สำเร็จก่อนเริ่มส่งใบข้อเสนอขายในระบบ FLIXO');
        openKycModal();
        return;
    }
    
    // PREVENT SPAM: Only allow one active proposal at a time before payment
    const activeMessages = isFirebaseEnabled ? (state.activeRoomMessages || []) : (activeRoom.messages || []);
    const hasPendingProposal = activeMessages.some(m => isActionablePendingProposal(m, activeRoom.sellerId));
    
    if (activeRoom.escrowStatus === 'none' && hasPendingProposal) {
        showToast('❌ ส่งไม่ได้: คุณมีข้อเสนอที่รอการตอบรับอยู่ กรุณารอผู้ซื้อปฏิเสธข้อเสนอเดิมก่อน', 'error');
        return;
    }
    
    const sendBtn = document.querySelector('#seller-panel button[onclick="sendProductProposal()"]');
    const name = document.getElementById('prop-name').value;
    const priceText = document.getElementById('prop-price').value;
    const normalizedPrice = priceText.trim();
    const validPriceText = /^(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(normalizedPrice);
    const price = validPriceText ? Number(normalizedPrice.replace(/,/g, '')) : NaN;
    const type = document.getElementById('prop-type').value;
    const category = document.getElementById('prop-category') ? document.getElementById('prop-category').value : 'other';
    const imageBase64 = window.propImageBase64 || null;
    const desc = document.getElementById('prop-desc').value;
    
    if (!name.trim() || !desc.trim() || !Number.isFinite(price) || price <= 0 || !Number.isSafeInteger(Math.round(price * 100))) {
        showToast('กรุณากรอกชื่อสินค้า รายละเอียด และราคาให้ถูกต้อง', 'error');
        return;
    }
    if (!imageBase64) {
        showToast('กรุณาแนบรูปสินค้าก่อนส่งใบเสนอราคา', 'error');
        return;
    }
    
    const proposal = {
        name, price, type, category, desc, imageBase64
    };
    
    proposalSending = true;
    if (sendBtn) {
        sendBtn.disabled = true;
        sendBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังส่ง...';
    }
    try {
        if (isFirebaseEnabled) {
            if (!db) throw new Error('Firestore unavailable');
            const roomRef = db.collection('rooms').doc(activeRoom.id);
            const proposalRef = roomRef.collection('messages').doc();
            const noticeRef = roomRef.collection('messages').doc();
            const batch = db.batch();
            const proposalTimestamp = Date.now();
            batch.update(roomRef, { escrowAmount: price });
            batch.set(proposalRef, {
                sender: state.loggedInUser.id,
                timestamp: getFormattedTime(),
                clientTimestamp: proposalTimestamp,
                serverTimestamp: firebase.firestore.FieldValue.serverTimestamp(),
                isProposal: true,
                proposal
            });
            batch.set(noticeRef, {
                sender: 'system',
                text: `ผู้ขายส่งใบเสนอราคา ฿${price.toLocaleString()} แล้ว ยังไม่เปิดรับชำระเงินจริง`,
                timestamp: getFormattedTime(),
                clientTimestamp: Date.now() + 10,
                serverTimestamp: firebase.firestore.FieldValue.serverTimestamp(),
                isSystem: true
            });
            await batch.commit();
            if (state.loggedInUser === sessionUser && state.activeRoomId === activeRoom.id) {
                activeRoom.escrowAmount = price;
                if (!state.activeRoomMessages.some(m => m.isProposal && m.clientTimestamp === proposalTimestamp)) {
                    state.activeRoomMessages.push({ sender: state.loggedInUser.id, isProposal: true, proposal, clientTimestamp: proposalTimestamp });
                }
                updateProposalUI();
            }
        } else {
            // Fallback local memory
            activeRoom.messages.push({
                sender: state.loggedInUser.id,
                timestamp: getFormattedTime(),
                clientTimestamp: Date.now(),
                isProposal: true,
                proposal: proposal
            });
            activeRoom.escrowAmount = price;
            activeRoom.messages.push({
                sender: 'system',
                text: `[โหมดจำลอง] ผู้ขายส่งใบเสนอราคา ฿${price.toLocaleString()} แล้ว ไม่มีการชำระเงินจริง`,
                timestamp: getFormattedTime(),
                clientTimestamp: Date.now() + 10,
                isSystem: true
            });
            updateViews();
        }
        if (state.loggedInUser === sessionUser && state.activeRoomId === activeRoom.id) {
            showToast('ส่งใบเสนอราคาแล้ว', 'success');
        }
        const formUnchanged = document.getElementById('prop-name').value === name &&
            document.getElementById('prop-price').value === priceText &&
            document.getElementById('prop-desc').value === desc &&
            document.getElementById('prop-type').value === type &&
            (document.getElementById('prop-category')?.value || 'other') === category;
        if (state.loggedInUser === sessionUser && state.activeRoomId === activeRoom.id && window.propImageBase64 === imageBase64 && formUnchanged) {
            window.propImageBase64 = null;
            const previewWrap = document.getElementById('product-img-preview-wrap');
            const placeholder = document.getElementById('upload-placeholder');
            if (previewWrap) previewWrap.style.display = 'none';
            if (placeholder) placeholder.style.display = 'flex';
            const propImgFile = document.getElementById('prop-img-file');
            if (propImgFile) propImgFile.value = '';
            document.getElementById('prop-name').value = '';
            document.getElementById('prop-price').value = '';
            document.getElementById('prop-desc').value = '';
        }
    } catch (err) {
        console.error('Sending proposal failed:', err);
        if (state.loggedInUser === sessionUser && state.activeRoomId === activeRoom.id) {
            showToast('ส่งใบเสนอราคาไม่สำเร็จ ข้อมูลยังอยู่ กรุณาลองอีกครั้ง', 'error');
        }
    } finally {
        proposalSending = false;
        if (sendBtn && state.loggedInUser === sessionUser && state.activeRoomId === activeRoom.id && !hasPendingProposal) {
            sendBtn.disabled = false;
            sendBtn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> ส่งข้อเสนอไปยังแชท';
        }
        if (state.loggedInUser && state.activeRoomId) updateProposalUI();
    }
}

// QR payments
function hasCurrentPaymentProposal(room, amount) {
    return (room.messages || []).some(message =>
        isActionablePendingProposal(message, room.sellerId) && Number(message.proposal.price) === amount
    );
}

function openPaymentQR(roomId, amount) {
    if (isFirebaseEnabled) {
        showToast('ยังไม่เปิดรับชำระเงินจริง: ต้องตรวจสถานะจากผู้ให้บริการก่อน', 'warning');
        return;
    }
    const targetRoom = state.rooms.find(r => r.id === roomId);
    if (!targetRoom || state.activeRoomId !== roomId || targetRoom.buyerId !== state.loggedInUser?.id || targetRoom.escrowStatus !== 'none' || targetRoom.status === 'closed' || targetRoom.hasDispute || !Number.isFinite(amount) || amount <= 0 || amount !== targetRoom.escrowAmount || !hasCurrentPaymentProposal(targetRoom, amount)) {
        showToast('เปิดขั้นตอนชำระเงินจำลองไม่ได้ กรุณาตรวจสอบดีลและบทบาทผู้ซื้อ', 'warning');
        return;
    }
    // MANDATORY KYC VERIFICATION: Everyone must verify KYC except Admins (0830158022 or 0831058022)
    const isAdmin = hasAdminUiAccess();
    if (!isAdmin && state.loggedInUser.kycStatus !== 'verified') {
        alert('ระเบียบความปลอดภัย: คุณต้องยืนยันตัวตน e-KYC ให้สำเร็จก่อนดำเนินขั้นตอนชำระเงิน');
        openKycModal();
        return;
    }
    
    window.pendingPaymentAmount = amount;
    window.pendingPaymentRoomId = roomId;

    document.getElementById('qr-pay-amount').innerText = `฿${amount.toLocaleString()}`;
    document.getElementById('qr-ref1').innerText = 'SE-' + Math.floor(100000 + Math.random() * 900000);
    document.getElementById('modal-qr-pay').style.display = 'flex';
}

function simulateKycPaymentSuccess() {
    if (isFirebaseEnabled) {
        showToast('ไม่สามารถจำลองการชำระเงินในระบบที่เชื่อม Firebase', 'error');
        return;
    }
    const roomId = window.pendingPaymentRoomId;
    const amount = window.pendingPaymentAmount;
    if (!roomId || !Number.isFinite(amount) || amount <= 0) return;
    const activeRoom = state.rooms.find(r => r.id === roomId);
    if (!activeRoom || roomId !== state.activeRoomId || activeRoom.buyerId !== state.loggedInUser?.id || activeRoom.escrowStatus !== 'none' || activeRoom.status === 'closed' || activeRoom.hasDispute) return;
    if (amount !== activeRoom.escrowAmount || !hasCurrentPaymentProposal(activeRoom, amount)) {
        showToast('ข้อเสนอเปลี่ยนหรือถูกปฏิเสธแล้ว กรุณาตรวจสอบข้อเสนอใหม่ก่อนจำลองชำระเงิน', 'warning');
        return;
    }
    closeModal('modal-qr-pay');
    // Local prototype only: no provider payment or held funds.
    activeRoom.escrowStatus = 'held';
    activeRoom.escrowAmount = amount;
    activeRoom.escrowMoneyState = 'สถานะกักยอดจำลอง (ไม่มีเงินจริง)';
    activeRoom.messages.push({
        sender: 'system',
        text: `[โหมดจำลอง] ตั้งสถานะกักยอด ฿${amount.toLocaleString()} เพื่อทดสอบขั้นตอนเท่านั้น ไม่มีการชำระหรือกักเงินจริง`,
        timestamp: getFormattedTime(),
        clientTimestamp: Date.now(),
        isSystem: true,
        escrowState: 'held'
    });
    updateViews();
    showToast(`จำลองสถานะกักยอด ฿${amount.toLocaleString()} แล้ว (ไม่มีเงินจริง)`, 'success');
}

// Spec 1.3.1.10: buyer must attach a photo of the item's actual received
// condition before confirming receipt; stored as dispute evidence alongside
// the seller's pre-ship photo (submitTrackingNumber -> shipEvidenceImg).
let receiptEvidenceRequest = 0;
let buyerReceiptEvidenceKey = null;
function clearReceiptEvidence() {
    receiptEvidenceRequest++;
    buyerReceiptEvidenceBase64 = null;
    buyerReceiptEvidenceKey = null;
    const input = document.getElementById('receipt-evidence-file-input');
    const wrap = document.getElementById('receipt-evidence-preview-wrap');
    const label = document.getElementById('confirm-receipt-btn-label');
    if (input) input.value = '';
    if (wrap) wrap.style.display = 'none';
    if (label) label.textContent = 'แนบภาพสินค้าและจบดีลจำลอง';
}
function handleReceiptEvidenceSelect(event) {
    if (isFirebaseEnabled) return;
    const file = event.target.files[0];
    if (!file) return;
    clearReceiptEvidence();
    if (!validateImageFile(file)) return;
    const key = `${state.loggedInUser?.id}:${state.activeRoomId}`;
    const request = receiptEvidenceRequest;
    resizeBase64ImageFromFile(file, function(resizedBase64) {
        if (request !== receiptEvidenceRequest || key !== `${state.loggedInUser?.id}:${state.activeRoomId}`) return;
        buyerReceiptEvidenceBase64 = resizedBase64;
        buyerReceiptEvidenceKey = key;
        const wrap = document.getElementById('receipt-evidence-preview-wrap');
        const img = document.getElementById('receipt-evidence-preview-img');
        const label = document.getElementById('confirm-receipt-btn-label');
        if (img) img.src = resizedBase64;
        if (wrap) wrap.style.display = 'block';
        if (label) label.textContent = 'ตรวจของครบแล้ว & จบดีลจำลอง';
        showToast('📸 แนบภาพสำเร็จ กดอีกครั้งเพื่อจบดีลจำลอง', 'success');
    }, function() {
        if (request !== receiptEvidenceRequest || key !== `${state.loggedInUser?.id}:${state.activeRoomId}`) return;
        showToast('อ่านภาพที่ได้รับไม่สำเร็จ กรุณาเลือกภาพใหม่', 'error');
    });
}

function triggerConfirmReceiptFlow(roomId) {
    if (isFirebaseEnabled) {
        showToast('ยังไม่เปิดการยืนยันรับสินค้าและโอนเงินจริง', 'warning');
        return;
    }
    const activeRoom = state.rooms.find(r => r.id === roomId);
    if (!activeRoom || roomId !== state.activeRoomId || activeRoom.buyerId !== state.loggedInUser?.id || activeRoom.escrowStatus !== 'held') return;
    if (!buyerReceiptEvidenceBase64 || buyerReceiptEvidenceKey !== `${state.loggedInUser.id}:${roomId}`) {
        showToast('📸 กรุณาแนบภาพสภาพสินค้าที่ได้รับก่อนยืนยันรับสินค้า', 'info');
        const input = document.getElementById('receipt-evidence-file-input');
        if (input) input.click();
        return;
    }
    confirmEscrowReceipt(roomId);
}

function confirmEscrowReceipt(roomId) {
    if (isFirebaseEnabled) {
        showToast('ยังไม่เปิดการปล่อยเงิน: ต้องตรวจยอดและสั่งโอนผ่านผู้ให้บริการที่อนุมัติ', 'warning');
        return;
    }
    const activeRoom = state.rooms.find(r => r.id === roomId);
    if (!activeRoom || roomId !== state.activeRoomId || activeRoom.buyerId !== state.loggedInUser?.id || activeRoom.escrowStatus !== 'held') return;
    if (!buyerReceiptEvidenceBase64 || buyerReceiptEvidenceKey !== `${state.loggedInUser.id}:${roomId}`) return;

    if (confirm('คุณแน่ใจว่าได้รับของครบถ้วนแล้ว? ระบบจะจบดีลจำลองและปิดแชท ไม่มีการโอนเงินจริง')) {
        const receiptImg = buyerReceiptEvidenceBase64;
        const evidenceMsg = { sender: state.loggedInUser.id, text: '📸 ภาพสภาพสินค้าที่ได้รับจริง', image: receiptImg, timestamp: getFormattedTime(), clientTimestamp: Date.now() };
            activeRoom.escrowStatus = 'released';
            activeRoom.status = 'closed';
            activeRoom.escrowMoneyState = 'จบดีลจำลอง ไม่มีการโอนเงินจริง';
            activeRoom.receiptEvidenceImg = receiptImg;
            activeRoom.messages.push(evidenceMsg, {
                sender: 'system',
                text: `🔒 [โหมดจำลอง]: ผู้ซื้อยืนยันรับของและจบดีลจำลอง ฿${activeRoom.escrowAmount.toLocaleString()} ไม่มีการโอนเงินจริง`,
                timestamp: getFormattedTime(),
                clientTimestamp: Date.now() + 1,
                isSystem: true,
                escrowState: 'released'
            });
            updateViews();
        clearReceiptEvidence();
        showToast('🔒 จบดีลจำลองแล้ว ไม่มีการโอนเงินจริง', 'success');
    }
}

// File base64 trigger for dispute evidence photo upload (compressed to fit Firestore 1MB limits)
let disputeEvidenceRequest = 0;
let disputeEvidenceKey = null;
let disputeFormRoomId = null;
function clearDisputeEvidence() {
    disputeEvidenceRequest++;
    disputeEvidenceBase64 = null;
    disputeEvidenceKey = null;
    const input = document.getElementById('dispute-evidence-file');
    const preview = document.getElementById('dispute-evidence-preview');
    const status = document.getElementById('dispute-evidence-status');
    if (input) input.value = '';
    if (preview) preview.style.display = 'none';
    if (status) status.textContent = '';
}
function handleDisputeFileChange(event) {
    const file = event.target.files[0];
    if (!file) return;
    // A replacement must invalidate the previous evidence even when its file
    // type or size is rejected. Otherwise the old photo can be submitted by
    // mistake while the picker shows a different selection.
    clearDisputeEvidence();
    if (!validateImageFile(file)) {
        const status = document.getElementById('dispute-evidence-status');
        if (status) status.textContent = 'รูปหลักฐานเดิมถูกล้างแล้ว กรุณาเลือกรูป JPG หรือ PNG ไม่เกิน 5MB';
        return;
    }
    const key = `${state.loggedInUser?.id}:${state.activeRoomId}`;
    if (disputeFormRoomId !== state.activeRoomId) return;
    const request = ++disputeEvidenceRequest;
    disputeEvidenceBase64 = null;
    disputeEvidenceKey = null;
    const status = document.getElementById('dispute-evidence-status');
    const preview = document.getElementById('dispute-evidence-preview');
    if (preview) preview.style.display = 'none';
    if (status) status.textContent = 'กำลังเตรียมภาพหลักฐาน…';
    resizeBase64ImageFromFile(file, function(resizedBase64) {
        if (request !== disputeEvidenceRequest || key !== `${state.loggedInUser?.id}:${state.activeRoomId}` || disputeFormRoomId !== state.activeRoomId) return;
        disputeEvidenceBase64 = resizedBase64;
        disputeEvidenceKey = key;
        const preview = document.getElementById('dispute-evidence-preview');
        if (preview) {
            preview.style.backgroundImage = `url('${resizedBase64}')`;
            preview.style.display = 'block';
        }
        if (status) status.textContent = 'ภาพหลักฐานพร้อมส่ง';
    }, function() {
        if (request !== disputeEvidenceRequest) return;
        if (status) status.textContent = 'อ่านภาพไม่สำเร็จ กรุณาเลือกใหม่';
    });
}

// Dispute modal trigger & submission
function triggerOpenDisputeModal(roomId) {
    const targetRoomId = roomId || state.activeRoomId;
    const room = state.rooms.find(r => r.id === targetRoomId);
    const userId = state.loggedInUser?.id;
    if (!room || targetRoomId !== state.activeRoomId || (room.buyerId !== userId && room.sellerId !== userId) || room.escrowStatus !== 'held' || room.hasDispute) {
        showToast('ดีลนี้ไม่เปิดให้สร้างข้อพิพาทใหม่', 'warning');
        return;
    }
    if (isFirebaseEnabled && chatMessagesLoadState !== 'ready') {
        showToast('รอโหลดประวัติแชทให้สำเร็จก่อนเปิดข้อพิพาท กรุณาลองใหม่ในแชท', 'error');
        return;
    }
    const isAdmin = hasAdminUiAccess();
    if (!isAdmin && state.loggedInUser.kycStatus !== 'verified') {
        alert('สมาชิกต้องยืนยันตัวตน (e-KYC) สำเร็จก่อนสร้างตั๋วพิพาทร้องเรียน');
        openKycModal();
        return;
    }
    
    // Auto-select category depending on buyer/seller role
    const isSeller = room && room.sellerId === state.loggedInUser.id;
    if (disputeFormRoomId !== targetRoomId) {
        clearDisputeEvidence();
        const reason = document.getElementById('dispute-reason');
        if (reason) reason.value = '';
    }
    disputeFormRoomId = targetRoomId;
    const categorySelect = document.getElementById('dispute-category');
    
    if (categorySelect && isSeller) {
        categorySelect.value = 'buyer_scam';
    } else if (categorySelect) {
        categorySelect.value = 'scam';
    }
    const supportButton = document.getElementById('btn-admin-support-chat');
    if (supportButton) {
        supportButton.disabled = isFirebaseEnabled;
        supportButton.textContent = isFirebaseEnabled ? 'ยังไม่เปิดแชทแอดมิน' : 'แชทแอดมินจำลอง';
    }
    
    document.getElementById('modal-dispute').style.display = 'flex';
}

async function startAdminSupportChat() {
    if (!state.loggedInUser) {
        showToast('❌ กรุณาเข้าสู่ระบบก่อนใช้งานแชทแอดมิน', 'error');
        return;
    }
    if (isFirebaseEnabled) {
        showToast('ยังไม่เปิดแชทแอดมินจริง: ต้องผูกกับบัญชีและสิทธิ์แอดมินฝั่งเซิร์ฟเวอร์ก่อน', 'warning');
        return;
    }

    const adminPartner = {
        id: '000-001',
        name: 'FLIXO Support Admin [โหมดจำลอง]',
        phone: '0830158022',
        kycStatus: 'verified',
        avatar: 'https://api.dicebear.com/7.x/bottts/svg?seed=admin'
    };

    const topic = `แชทช่วยเหลือตรงกับ Admin FLIXO (สมาชิก: ${state.loggedInUser.name})`;
    const buyerId = state.loggedInUser.id;
    const buyerName = state.loggedInUser.name;
    const sellerId = adminPartner.id;
    const sellerName = adminPartner.name;

    showToast('💬 กำลังเชื่อมต่อแชทตรงกับ Admin...', 'info');

    if (isFirebaseEnabled && db) {
        try {
            const querySnapshot = await db.collection('rooms')
                .where('ids', 'array-contains', state.loggedInUser.id)
                .get();

            let adminRoomDoc = null;
            querySnapshot.forEach(doc => {
                const data = doc.data();
                if ((data.buyerId === adminPartner.id || data.sellerId === adminPartner.id) && data.status !== 'closed') {
                    adminRoomDoc = doc;
                }
            });

            if (adminRoomDoc) {
                state.activeRoomId = adminRoomDoc.id;
                closeModal('modal-dispute');
                changeAppTab('deals');
                showToast('💬 เข้าสู่ห้องแชท Admin FLIXO เรียบร้อย', 'success');
                return;
            }

            // Create new Admin Support Room in Firestore
            const newDoc = {
                ids: [buyerId, sellerId],
                buyerName, buyerId,
                sellerName, sellerId,
                topic,
                escrowStatus: 'none',
                escrowAmount: 0,
                escrowMoneyState: 'ช่องทางติดต่อแอดมินโดยตรง',
                hasDispute: false,
                dispute: null,
                isAdminSupport: true
            };

            const docRef = await db.collection('rooms').add(newDoc);
            state.activeRoomId = docRef.id;

            await docRef.collection('messages').add({
                sender: 'system',
                text: `💬 ห้องแชทช่วยเหลือตรงกับ Admin FLIXO ผู้ใช้งานสามารถพิมพ์ข้อความเจรจาหรือสอบถามปัญหาได้ที่นี่`,
                timestamp: getFormattedTime(),
                clientTimestamp: Date.now(),
                serverTimestamp: firebase.firestore.FieldValue.serverTimestamp(),
                isSystem: true
            });

            closeModal('modal-dispute');
            changeAppTab('deals');
            showToast('💬 เปิดแชทตรงกับ Admin FLIXO สำเร็จ', 'success');
        } catch (err) {
            console.error("Admin chat error:", err);
            showToast('❌ ไม่สามารถสร้างห้องแชทแอดมินได้', 'error');
        }
    } else {
        // Local Fallback
        let activeAdminRoom = state.rooms.find(r => 
            (r.buyerId === adminPartner.id || r.sellerId === adminPartner.id) &&
            !state.closedRooms.includes(r.id) && r.status !== 'closed'
        );

        if (activeAdminRoom) {
            state.activeRoomId = activeAdminRoom.id;
            closeModal('modal-dispute');
            changeAppTab('deals');
            updateViews();
            return;
        }

        const dealId = `admin-room-${Date.now()}`;
        const newRoom = {
            id: dealId,
            buyerName, buyerId,
            sellerName, sellerId,
            topic,
            escrowStatus: 'none',
            escrowAmount: 0,
            escrowMoneyState: 'ช่องทางติดต่อแอดมินโดยตรง',
            hasDispute: false,
            dispute: null,
            activeRole: 'buyer',
            isAdminSupport: true,
            messages: [
                {
                    sender: 'system',
                    text: `💬 ห้องแชทช่วยเหลือตรงกับ Admin FLIXO ผู้ใช้งานสามารถพิมพ์ข้อความเจรจาหรือสอบถามปัญหาได้ที่นี่`,
                    timestamp: getFormattedTime(),
                    clientTimestamp: Date.now(),
                    isSystem: true
                }
            ]
        };

        state.rooms.unshift(newRoom);
        state.activeRoomId = dealId;
        closeModal('modal-dispute');
        changeAppTab('deals');
        updateViews();
        showToast('💬 เปิดแชทตรงกับ Admin FLIXO สำเร็จ', 'success');
    }
}

let disputeSubmitting = false;
async function submitDispute() {
    if (disputeSubmitting) return;
    disputeSubmitting = true;
    const submitBtn = document.querySelector('button[onclick="submitDispute()"]');
    const originalBtnHtml = submitBtn ? submitBtn.innerHTML : 'ยืนยันเปิดข้อพิพาท';
    
    try {
        if (submitBtn) {
            submitBtn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> กำลังส่งเรื่องให้ผู้ดูแล...';
            submitBtn.disabled = true;
        }

        const activeRoom = state.rooms.find(r => r.id === state.activeRoomId);
        if (!activeRoom) {
            alert('ไม่พบห้องดีลที่กำลังทำรายการ');
            if (submitBtn) { submitBtn.innerHTML = originalBtnHtml; submitBtn.disabled = false; }
            return;
        }
        const reporterId = state.loggedInUser?.id;
        const sessionUser = state.loggedInUser;
        if (activeRoom.buyerId !== reporterId && activeRoom.sellerId !== reporterId) {
            showToast('เฉพาะคู่ค้าในดีลนี้เท่านั้นที่เปิดข้อพิพาทได้', 'error');
            return;
        }
        if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
            showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนส่งข้อพิพาท', 'error');
            return;
        }
        if (!hasAdminUiAccess() && sessionUser.kycStatus !== 'verified') {
            showToast('กรุณายืนยันตัวตนก่อนส่งข้อพิพาท', 'error');
            openKycModal();
            return;
        }
        if (activeRoom.escrowStatus !== 'held' || activeRoom.hasDispute) {
            showToast('ดีลนี้ไม่เปิดให้สร้างข้อพิพาทใหม่', 'warning');
            return;
        }
        if (isFirebaseEnabled && chatMessagesLoadState !== 'ready') {
            showToast('รอโหลดประวัติแชทให้สำเร็จก่อนส่งข้อพิพาท กรุณาลองใหม่ในแชท', 'error');
            return;
        }
        
        const category = document.getElementById('dispute-category').value;
        const reasonInput = document.getElementById('dispute-reason').value.trim();
        const contactDetail = document.getElementById('dispute-contact-detail') ? document.getElementById('dispute-contact-detail').value.trim() : '';
        const contactPhone = contactDetail.replace(/[\s-]/g, '');
        
        if (!reasonInput) {
            alert('กรุณากรอกรายละเอียดเหตุผลข้อพิพาท');
            if (submitBtn) { submitBtn.innerHTML = originalBtnHtml; submitBtn.disabled = false; }
            return;
        }

        // Spec 1.3.3.2: the admin needs a callback phone number for a dispute.
        if (!contactDetail) {
            alert('กรุณาระบุเบอร์โทรศัพท์ให้แอดมินติดต่อกลับ');
            if (submitBtn) { submitBtn.innerHTML = originalBtnHtml; submitBtn.disabled = false; }
            return;
        }
        if (!/^0[0-9]{8,9}$/.test(contactPhone)) {
            alert('กรุณากรอกเบอร์โทรศัพท์ให้ถูกต้อง (ขึ้นต้นด้วย 0 จำนวน 9-10 หลัก)');
            if (submitBtn) { submitBtn.innerHTML = originalBtnHtml; submitBtn.disabled = false; }
            return;
        }

        const reason = `${reasonInput}\n[เบอร์โทรติดต่อกลับ: ${contactPhone}]`;
        
        // MANDATORY REAL EVIDENCE UPLOAD
        if (!disputeEvidenceBase64 || disputeFormRoomId !== activeRoom.id || disputeEvidenceKey !== `${reporterId}:${activeRoom.id}`) {
            alert('ความปลอดภัยของระบบ: กรุณาอัปโหลดรูปภาพหลักฐานการทุจริตอย่างน้อย 1 รูป เพื่อประกอบสำนวนร้องเรียน');
            if (submitBtn) { submitBtn.innerHTML = originalBtnHtml; submitBtn.disabled = false; }
            return;
        }
        const submittedEvidence = disputeEvidenceBase64;
        
        // Queue for manual review without exposing chat or contact data to an AI API
        const messagesPool = isFirebaseEnabled ? state.activeRoomMessages : activeRoom.messages;
        const aiAnalysis = await runAiDisputeClassification(messagesPool, activeRoom.escrowAmount);
        if (state.loggedInUser?.id !== reporterId || state.activeRoomId !== activeRoom.id) return;
        if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
            showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนส่งข้อพิพาท', 'error');
            return;
        }
        if (!disputeEvidenceBase64 || disputeFormRoomId !== activeRoom.id || disputeEvidenceKey !== `${reporterId}:${activeRoom.id}`) return;
        if (!hasAdminUiAccess() && state.loggedInUser.kycStatus !== 'verified') {
            showToast('สถานะยืนยันตัวตนเปลี่ยนแล้ว กรุณาตรวจสอบ KYC ก่อนส่งข้อพิพาท', 'error');
            return;
        }
        if (isFirebaseEnabled && chatMessagesLoadState !== 'ready') {
            showToast('ประวัติแชทเปลี่ยนระหว่างส่งข้อพิพาท กรุณาโหลดใหม่แล้วลองอีกครั้ง', 'error');
            return;
        }
        const currentRoom = state.rooms.find(r => r.id === activeRoom.id);
        if (!currentRoom || currentRoom.escrowStatus !== 'held' || currentRoom.hasDispute) return;
        const reporterRole = activeRoom.buyerId === reporterId ? 'ผู้ซื้อ' : 'ผู้ขาย';
        
        const disputeData = {
            roomId: activeRoom.id,
            buyerName: activeRoom.buyerName,
            sellerName: activeRoom.sellerName,
            reporterId,
            reporterRole: reporterRole,
            amount: activeRoom.escrowAmount,
            status: 'suspended',
            category: category,
            reason: reason,
            evidenceImg: disputeEvidenceBase64, // Write real base64 upload data to server
            aiPriority: aiAnalysis.priority,
            aiAnalysis: aiAnalysis.summary,
            aiVerdict: aiAnalysis.verdict,
            confidence: aiAnalysis.confidence,
            classifications: aiAnalysis.classifications
        };
        
        if (isFirebaseEnabled) {
            showToast('⏳ กำลังส่งเรื่องเข้าสู่ระบบ...', 'info');
            try {
                if (!db) throw new Error('Firestore unavailable');
                const docRef = db.collection('disputes').doc();
                const roomRef = db.collection('rooms').doc(activeRoom.id);
                const noticeRef = roomRef.collection('messages').doc();
                const batch = db.batch();
                batch.set(docRef, disputeData);
                batch.update(roomRef, {
                    escrowStatus: 'suspended',
                    escrowMoneyState: 'มีข้อพิพาท ยังไม่ยืนยันยอดเงินจริงจากผู้ให้บริการ',
                    hasDispute: true
                });
                batch.set(noticeRef, {
                    sender: 'system',
                    text: `⚠️ เปิดตั๋วข้อพิพาท #${docRef.id.slice(0, 5)} โดย${reporterRole} [ร้องเรียน: ${getCategoryLabel(category)}] ยังไม่ยืนยันยอดเงินจริงจากผู้ให้บริการ`,
                    timestamp: getFormattedTime(),
                    clientTimestamp: Date.now(),
                    serverTimestamp: firebase.firestore.FieldValue.serverTimestamp(),
                    isSystem: true,
                    escrowState: 'suspended'
                });
                await batch.commit();
                if (state.loggedInUser !== sessionUser || state.activeRoomId !== activeRoom.id ||
                    disputeFormRoomId !== activeRoom.id || disputeEvidenceBase64 !== submittedEvidence) return;
                
                // Clear dispute form and state ONLY after successful upload
                closeModal('modal-dispute');
                clearDisputeEvidence();
                document.getElementById('dispute-reason').value = '';
                const fileInput = document.getElementById('dispute-evidence-file');
                if (fileInput) fileInput.value = '';
                const preview = document.getElementById('dispute-evidence-preview');
                if (preview) preview.style.display = 'none';
                
                alert('ส่งเรื่องร้องเรียนสำเร็จแล้ว สถานะดีลเป็นข้อพิพาท ยังไม่ยืนยันยอดเงินจริง');
            } catch (err) {
                console.error("Firebase dispute upload error:", err);
                if (state.loggedInUser === sessionUser && state.activeRoomId === activeRoom.id) {
                    alert("❌ เกิดข้อผิดพลาดในการส่งข้อมูล: " + err.message + "\nกรุณาลองใหม่อีกครั้ง");
                }
            }
        } else {
            // Local fallback path
            const disputeId = state.disputes.length + 1;
            const ticket = {
                id: disputeId,
                ...disputeData
            };
            state.disputes.push(ticket);
            
            activeRoom.escrowStatus = 'suspended';
            activeRoom.escrowMoneyState = 'ระงับบัญชีดีล (ข้อร้องเรียนพิพาท)';
            activeRoom.hasDispute = true;
            activeRoom.dispute = ticket;
            
            activeRoom.messages.push({
                sender: 'system',
                text: `⚠️ เปิดตั๋วข้อพิพาท #${disputeId} โดย${reporterRole} [ปัญหา: ${getCategoryLabel(category)}] บันทึกข้อพิพาทเพื่อรอผู้ดูแลตรวจสอบ (ยังไม่มีผลวิเคราะห์ AI)`,
                timestamp: getFormattedTime(),
                clientTimestamp: Date.now(),
                isSystem: true,
                escrowState: 'suspended'
            });
            updateViews();
            
            closeModal('modal-dispute');
            clearDisputeEvidence();
            document.getElementById('dispute-reason').value = '';
            const fileInput = document.getElementById('dispute-evidence-file');
            if (fileInput) fileInput.value = '';
            const preview = document.getElementById('dispute-evidence-preview');
            if (preview) preview.style.display = 'none';
            
            alert('บันทึกข้อพิพาทในโหมดจำลองแล้ว ไม่มีการกักหรือโอนเงินจริง');
        }
    } catch (e) {
        console.error("Error in submitDispute:", e);
        alert("❌ เกิดข้อผิดพลาดทางเทคนิค: " + e.message);
    } finally {
        disputeSubmitting = false;
        if (submitBtn) { 
            submitBtn.innerHTML = originalBtnHtml; 
            submitBtn.disabled = false; 
        }
    }
}

function getCategoryLabel(cat) {
    const labels = {
        scam: 'โดนโกง/ขาดการติดต่อ',
        buyer_scam: 'ผู้ซื้อได้รับสินค้าแล้วแต่ปฏิเสธโอนเงิน/ทุจริต',
        mismatch: 'สินค้าไม่ตรงปก',
        damaged: 'ชำรุดเสียหาย',
        unauthorized: 'บัญชีโดนดึงสิทธิ์คืน/แฮก',
        other: 'อื่นๆ'
    };
    return labels[cat] || cat;
}

// Until a trusted server proxy and reviewed data handling exist, dispute
// evidence stays in FLIXO. Do not send private chat or contact details to an
// AI provider from the browser or manufacture a confidence score.
async function runAiDisputeClassification(chatLogs, amount) {
    return {
        priority: 'UNREVIEWED',
        verdict: 'MANUAL_REVIEW',
        confidence: 'ยังไม่ประเมิน',
        summary: 'รอผู้ดูแลตรวจสอบหลักฐานและบทสนทนา',
        classifications: { problem: 'Unknown', goods: 'Unknown', tier: 'Unknown' }
    };
}

// ==========================================================================
// Admin Control Room Logic
// ==========================================================================

function renderAdminPanel() {
    // Stat 1: Users Count (Spec 1.3.4.1: real online-user count via presence heartbeat)
    if (isFirebaseEnabled) {
        updateOnlineUserCountDisplay();
    } else {
        const statUsers = document.getElementById('admin-stat-users');
        if (statUsers) statUsers.innerText = `${MOCK_USERS.length} คน`;
    }
    
    // Stat 2: Escrow Locked
    let totalEscrow = 0;
    state.rooms.forEach(r => {
        if (r.escrowStatus === 'held' || r.escrowStatus === 'suspended') {
            const amt = Number(r.escrowAmount) || Number(r.amount) || 0;
            totalEscrow += amt;
        }
    });
    // Fallback if state.rooms hasn't loaded room amount yet, calculate from active dispute tickets
    if (totalEscrow === 0 && state.disputes && state.disputes.length > 0) {
        state.disputes.forEach(d => {
            if (d.status === 'suspended') {
                totalEscrow += (Number(d.amount) || 0);
            }
        });
    }
    const statEscrow = document.getElementById('admin-stat-escrow');
    if (statEscrow) statEscrow.innerText = `฿${totalEscrow.toLocaleString()}`;
    
    // Stat 3: KYC Pending
    const pendingKyc = state.kycQueue.filter(k => k.status === 'pending').length;
    const statKyc = document.getElementById('admin-stat-kyc');
    if (statKyc) statKyc.innerText = pendingKyc;
    
    // Stat 4: Active Disputes
    const activeDisputes = state.disputes.filter(d => d.status === 'suspended').length;
    const statDisputes = document.getElementById('admin-stat-disputes');
    if (statDisputes) statDisputes.innerText = activeDisputes;
    
    // Notif badge count
    const adminBadge = document.getElementById('admin-notif-badge');
    const totalNotifs = pendingKyc + activeDisputes;
    if (adminBadge) {
        if (totalNotifs > 0) {
            adminBadge.innerText = totalNotifs;
            adminBadge.style.display = 'block';
        } else {
            adminBadge.style.display = 'none';
        }
    }
    
    renderKycQueue();
    // Render Disputes Table
    const disputeTbody = document.getElementById('admin-dispute-tbody');
    if (disputeTbody) {
        let disputeHtml = '';
        const filteredDisputes = state.disputes.filter(d => 
            state.showArchivedDisputes 
                ? (state.archivedDisputes||[]).includes(d.id) 
                : !(state.archivedDisputes||[]).includes(d.id)
        );
        if (filteredDisputes.length === 0 && isFirebaseEnabled && state.adminDisputesLoadState === 'loading') {
            disputeHtml = '<tr><td colspan="6" class="text-center text-muted" style="padding:24px;">กำลังโหลดตั๋วข้อพิพาท...</td></tr>';
        } else if (filteredDisputes.length === 0 && isFirebaseEnabled && state.adminDisputesLoadState === 'error') {
            disputeHtml = '<tr><td colspan="6" class="text-center text-muted" style="padding:24px;">โหลดตั๋วข้อพิพาทไม่สำเร็จ <button type="button" class="btn-secondary btn-sm" onclick="listenToAdminDisputes(true)">ลองใหม่</button></td></tr>';
        } else if (filteredDisputes.length === 0) {
            disputeHtml = `<tr><td colspan="6" class="text-center text-muted" style="padding: 24px;"><i class="fa-solid fa-box-open" style="margin-right:6px;"></i> ${state.showArchivedDisputes ? 'ไม่มีตั๋วที่เก็บไว้' : 'ไม่มีตั๋วข้อพิพาทเปิดค้าง'}</td></tr>`;
        } else {
            filteredDisputes.forEach(d => {
                const activeRoom = state.rooms.find(r => r.id === d.roomId);
                const topic = activeRoom ? activeRoom.topic : 'ดีลซื้อขายทั่วไป';
                const isSelected = state.activeDisputeId === d.id ? 'class="selected-dispute-row cursor-pointer"' : 'class="cursor-pointer"';
                
                let statusLabel = '';
                if (d.status === 'suspended') statusLabel = '<span class="badge bg-red">ระงับเงินชั่วคราว</span>';
                else if (d.status === 'resolved_refunded') statusLabel = `<span class="badge text-muted">${isFirebaseEnabled ? 'บันทึกผลคืนเงิน (ยังไม่ยืนยันการโอน)' : 'จำลองคืนเงินผู้ซื้อ'}</span>`;
                else if (d.status === 'resolved_released') statusLabel = `<span class="badge status-green">${isFirebaseEnabled ? 'บันทึกผลจ่ายเงิน (ยังไม่ยืนยันการโอน)' : 'จำลองจ่ายผู้ขาย'}</span>`;
                
                let priorityBadge = '';
                if (d.aiPriority === 'HIGH') priorityBadge = '<span class="badge bg-red animate-pulse">HIGH</span>';
                else if (d.aiPriority === 'MEDIUM') priorityBadge = '<span class="badge text-warning">MEDIUM</span>';
                else priorityBadge = '<span class="badge text-muted">รอตรวจ</span>';
                
                const roomShortId = d.roomId ? (d.roomId.length > 8 ? d.roomId.slice(0,6) : d.roomId) : 'N/A';
                
                disputeHtml += `
                    <tr ${isSelected} data-admin-action="select" data-dispute-id="${escapeHtml(d.id)}">
                        <td><strong>ดีล #${escapeHtml(roomShortId)}</strong><br><span class="text-muted font-10">${escapeHtml(topic.substring(0, 20))}...</span></td>
                        <td>${escapeHtml(d.buyerName)}</td>
                        <td><strong>฿${(Number(d.amount) || 0).toLocaleString()}</strong></td>
                        <td>${priorityBadge}</td>
                        <td>${statusLabel}</td>
                        <td>
                            <div style="display:flex;gap:4px;">
                                <button class="btn-primary btn-sm" data-admin-action="select" data-dispute-id="${escapeHtml(d.id)}" style="border-radius: 100px; padding: 4px 10px; font-size: 11px;">ดูข้อพิพาท</button>
                                <button class="btn-secondary btn-sm" data-admin-action="archive" data-dispute-id="${escapeHtml(d.id)}" title="${(state.archivedDisputes||[]).includes(d.id) ? 'นำกลับมา' : 'เก็บตั๋วนี้'}" style="border-radius: 100px; padding: 4px 8px; font-size: 11px;"><i class="fa-solid fa-${(state.archivedDisputes||[]).includes(d.id) ? 'inbox' : 'box-archive'}"></i></button>
                            </div>
                        </td>
                    </tr>
                `;
            });
        }
        disputeTbody.innerHTML = disputeHtml;
        disputeTbody.onclick = event => {
            const target = event.target.closest('[data-admin-action]');
            if (!target || !disputeTbody.contains(target)) return;
            const id = target.dataset.disputeId;
            if (target.dataset.adminAction === 'archive') toggleArchiveDispute(id);
            else adminSelectDispute(id);
        };
    }
    
    renderAdminInvestigatorCard();
}

// Select dispute and load its chat history for the admin investigator card
function adminSelectDispute(id) {
    if (isFirebaseEnabled && !hasAdminUiAccess()) return;
    const ticket = state.disputes.find(d => d.id === id);
    if (!ticket) return;
    const request = ++adminDisputeMessageRequest;
    const sessionUser = state.loggedInUser;
    state.activeDisputeId = id;
    state.adminDisputeMessages = [];
    
    state.adminDisputeLogsState = ticket && isFirebaseEnabled ? 'loading' : 'ready';
    updateViews();
    if (ticket && isFirebaseEnabled) {
        // Query the specific room messages for the admin view
        const onLogsError = err => {
            if (request !== adminDisputeMessageRequest || state.loggedInUser !== sessionUser || state.activeDisputeId !== id || !hasAdminUiAccess() || !state.disputes.some(d => d.id === id && d.roomId === ticket.roomId)) return;
            console.error("Error loading dispute logs:", err);
            state.adminDisputeLogsState = 'error';
            updateViews();
        };
        try {
            db.collection('rooms').doc(ticket.roomId).collection('messages').orderBy('clientTimestamp').get()
            .then(snapshot => {
                if (request !== adminDisputeMessageRequest || state.loggedInUser !== sessionUser || state.activeDisputeId !== id || !hasAdminUiAccess() || !state.disputes.some(d => d.id === id && d.roomId === ticket.roomId)) return;
                let msgs = [];
                snapshot.forEach(doc => msgs.push(doc.data()));
                state.adminDisputeMessages = msgs;
                state.adminDisputeLogsState = 'ready';
                updateViews();
            })
            .catch(onLogsError);
        } catch (err) {
            onLogsError(err);
        }
    }
}

function renderAdminInvestigatorCard() {
    const card = document.getElementById('admin-investigator-content');
    if (!card) return;
    
    const ticket = state.disputes.find(d => d.id === state.activeDisputeId);
    if (!ticket) {
        card.innerHTML = `
            <div class="ai-empty-state-wrap">
                <div class="ai-empty-icon"><i class="fa-solid fa-brain-circuit"></i></div>
                <p>เลือกตั๋วข้อพิพาทเพื่อดูหลักฐานและบทสนทนา</p>
            </div>
        `;
        return;
    }
    
    const activeRoom = state.rooms.find(r => r.id === ticket.roomId);
    let logsHtml = '';
    
    // Retrieve correct historical logs
    const sourceMsgs = isFirebaseEnabled ? state.adminDisputeMessages : activeRoom?.messages;
    const validMsgs = (Array.isArray(sourceMsgs) ? sourceMsgs : []).filter(m => m && typeof m === 'object' && !m.isSystem && !m.isProposal);
    
    if (isFirebaseEnabled && state.adminDisputeLogsState === 'loading') {
        logsHtml = '<div class="text-muted font-11 text-center" style="padding: 10px;">กำลังโหลดบทสนทนา…</div>';
    } else if (isFirebaseEnabled && state.adminDisputeLogsState === 'error') {
        logsHtml = '<div class="text-muted font-11 text-center" style="padding: 10px;">โหลดบทสนทนาไม่สำเร็จ กดเลือกข้อพิพาทนี้เพื่อลองอีกครั้ง</div>';
    } else if (validMsgs.length === 0) {
        logsHtml = `<div class="text-muted font-11 text-center" style="padding: 10px;">ไม่มีประวัติแชทเจรจาในห้องนี้</div>`;
    } else {
        const lastMsgs = validMsgs.slice(-4);
        lastMsgs.forEach(m => {
            const isBuyerSender = activeRoom && m.sender === activeRoom.buyerId;
            const isSellerSender = activeRoom && m.sender === activeRoom.sellerId;
            const senderRoleText = isBuyerSender ? 'ผู้ซื้อ' : (isSellerSender ? 'ผู้ขาย' : 'ไม่ทราบผู้ส่ง');
            const senderClass = isBuyerSender ? 'sender-buyer' : (isSellerSender ? 'sender-seller' : '');
            
            let msgText = typeof m.text === 'string' ? m.text.trim() : '';
            if (!msgText && (m.imageBase64 || m.image)) msgText = '📷 [แนบรูปภาพหลักฐานในแชท]';
            if (!msgText) msgText = '[ข้อความรูปแบบไม่ถูกต้องหรือว่างเปล่า]';
            
            const isHighlighted = msgText.includes('โกง') || msgText.includes('บล็อค') || msgText.includes('รหัส') || msgText.includes('ไม่ตอบ') || msgText.includes('คืนเงิน');
            
            logsHtml += `
                <div class="ai-chat-bubble ${isHighlighted ? 'highlighted' : ''}">
                    <span class="sender-name ${senderClass}">[${senderRoleText}]:</span>
                    <span>${escapeHtml(msgText)}</span>
                </div>
            `;
        });
    }
    
    const isRefund = ticket.aiVerdict === 'REFUND_BUYER';
    const isRelease = ticket.aiVerdict === 'RELEASE_SELLER';
    const verdictClass = isRefund ? 'verdict-refund' : (isRelease ? 'verdict-release' : '');
    const verdictText = isRefund ? 'ข้อเสนอแนะ: ตรวจสอบการคืนเงินผู้ซื้อ'
        : (isRelease ? 'ข้อเสนอแนะ: ตรวจสอบการจ่ายเงินผู้ขาย' : 'ยังไม่มีคำแนะนำผลคดี ให้แอดมินตรวจสอบหลักฐาน');
    
    let actionsHtml = '';
    if (ticket.status === 'suspended') {
        actionsHtml = isFirebaseEnabled
            ? '<div class="alert-box alert-warning">ยังตัดสินการโอนเงินจริงไม่ได้: ต้องเชื่อมผู้ให้บริการและบังคับสิทธิ์แอดมินที่เซิร์ฟเวอร์</div>'
            : `
            <div style="display: flex; gap: 8px; margin-top: 10px;">
                <button class="btn-danger" data-admin-verdict="refund" style="flex: 1; border-radius: var(--radius-sm); padding: 8px 12px; font-size: 12.5px;">
                    <i class="fa-solid fa-rotate-left"></i> จำลองคืนยอดผู้ซื้อ
                </button>
                <button class="btn-success" data-admin-verdict="release" style="flex: 1; border-radius: var(--radius-sm); padding: 8px 12px; font-size: 12.5px;">
                    <i class="fa-solid fa-check"></i> จำลองปล่อยยอดผู้ขาย
                </button>
            </div>
        `;
    } else if (ticket.status === 'resolved_refunded' || ticket.status === 'resolved_released') {
        const label = ticket.status === 'resolved_refunded' ? 'บันทึกผลคืนเงิน' : 'บันทึกผลปล่อยยอด';
        actionsHtml = `
            <div class="alert-box alert-info text-center" style="margin-top: 10px; font-size: 12px;">
                <i class="fa-solid fa-lock"></i> คำตัดสินสิ้นสุด: ${label}
            </div>
        `;
    } else {
        actionsHtml = '<div class="alert-box alert-warning">สถานะข้อพิพาทไม่ถูกต้อง กรุณาตรวจสอบข้อมูลก่อนดำเนินการ</div>';
    }
    
    const imgUrl = ticket.evidenceImg
        ? safeChatImageSource(ticket.evidenceImg)
        : (MOCK_PHOTOS.evidence && MOCK_PHOTOS.evidence[ticket.evidence]) || '';
    
    // Classifications Fallback logic
    let problemVal = (ticket.classifications && ticket.classifications.problem && ticket.classifications.problem !== 'API Error' && ticket.classifications.problem !== 'Unknown')
        ? ticket.classifications.problem 
        : (typeof getCategoryLabel === 'function' ? getCategoryLabel(ticket.category) : 'โดนโกง/ขาดการติดต่อ');
        
    let goodsVal = (ticket.classifications && ticket.classifications.goods && ticket.classifications.goods !== 'Unknown')
        ? ticket.classifications.goods 
        : (activeRoom && activeRoom.topic ? activeRoom.topic : 'สินค้าตามสัญญาดีล');
        
    let tierVal = (ticket.classifications && ticket.classifications.tier && ticket.classifications.tier !== 'Unknown')
        ? ticket.classifications.tier 
        : `฿${(ticket.amount || 0).toLocaleString()}`;
        
    let confidenceVal = ticket.confidence || 'ไม่ระบุ';
    
    card.innerHTML = `
        <div class="ai-details-wrapper">
            <!-- Header Card -->
            <div class="ai-header-card">
                <i class="fa-solid fa-microchip"></i>
                <div>
                    <strong>ข้อมูลประกอบการตรวจข้อพิพาท</strong>
                    <div style="font-size: 11px; color: var(--text-muted); margin-top: 1px;">ข้อมูลที่ผู้ใช้ส่งมา ยังไม่ผ่านการวิเคราะห์ AI</div>
                </div>
            </div>
            
            <!-- AI Classification Badges Section -->
            <div class="ai-card-section">
                <div class="ai-card-section-title"><i class="fa-solid fa-tags" style="color:var(--accent);"></i> หมวดหมู่ประเมิน 3 มิติ</div>
                <div class="ai-classification-badges">
                    <span class="ai-badge"><i class="fa-solid fa-triangle-exclamation"></i> ปัญหา: ${escapeHtml(problemVal)}</span>
                    <span class="ai-badge"><i class="fa-solid fa-box"></i> สินค้า: ${escapeHtml(goodsVal)}</span>
                    <span class="ai-badge"><i class="fa-solid fa-coins"></i> มูลค่า: ${escapeHtml(tierVal)}</span>
                </div>
            </div>
            
            <!-- Summary of Claim -->
            <div class="ai-card-section">
                <div class="ai-card-section-title"><i class="fa-solid fa-quote-left" style="color:var(--accent);"></i> สรุปข้อร้องเรียนผู้ร้อง</div>
                <div class="ai-quote-box">"${escapeHtml(ticket.reason || 'ไม่มีรายละเอียดระบุเพิ่มเติม')}"</div>
            </div>
            
            <!-- Chat Excerpts -->
            <div class="ai-card-section">
                <div class="ai-card-section-title"><i class="fa-regular fa-comments" style="color:var(--accent);"></i> บทสนทนาสำคัญล่าสุด</div>
                <div class="ai-chat-excerpt-list">${logsHtml}</div>
            </div>
            
            <!-- AI Verdict Recommendation -->
            <div class="ai-verdict-card ${verdictClass}">
                <div class="ai-verdict-header">
                    <span><i class="fa-solid fa-gavel"></i> สถานะการพิจารณา</span>
                    <span>ผลประเมิน ${escapeHtml(confidenceVal)}</span>
                </div>
                <div class="ai-verdict-main">${verdictText}</div>
            </div>
            
            <!-- Evidence Image Section -->
            ${imgUrl ? `
            <div class="ai-card-section">
                <div class="ai-card-section-title"><i class="fa-solid fa-image" style="color:var(--accent);"></i> รูปภาพหลักฐานแนบ (คลิกขยายดูรูปใหญ่)</div>
                <div class="ai-evidence-img-container" id="admin-dispute-evidence">
                    <img src="${imgUrl}" alt="หลักฐาน" class="ai-evidence-img">
                </div>
            </div>
            ` : ''}
            
            <!-- Admin Action Buttons -->
            <div class="ai-card-section">
                <div class="ai-card-section-title"><i class="fa-solid fa-scale-balanced" style="color:var(--accent);"></i> คำตัดสินผู้ดูแลระบบ (Admin Verdict)</div>
                ${actionsHtml}
            </div>
        </div>
    `;
    const evidence = card.querySelector('#admin-dispute-evidence');
    if (evidence) evidence.onclick = () => openFullImageModal(imgUrl);
    card.querySelectorAll('[data-admin-verdict]').forEach(button => {
        button.onclick = () => adminResolveDispute(ticket.id, button.dataset.adminVerdict);
    });
}

function adminResolveDispute(disputeId, verdict) {
    if (isFirebaseEnabled) {
        showToast('ยังตัดสินการโอนเงินจริงไม่ได้: ต้องตรวจธุรกรรมผ่านผู้ให้บริการและสิทธิ์แอดมินที่เซิร์ฟเวอร์', 'error');
        return;
    }
    if (!hasAdminUiAccess()) {
        showToast('เฉพาะผู้ดูแลระบบเท่านั้นที่บันทึกผลข้อพิพาทจำลองได้', 'error');
        return;
    }
    if (verdict !== 'refund' && verdict !== 'release') {
        showToast('ผลตัดสินข้อพิพาทไม่ถูกต้อง', 'error');
        return;
    }
    const ticket = state.disputes.find(d => d.id === disputeId);
    if (!ticket) return;

    if (ticket.status !== 'suspended') {
        showToast('ข้อพิพาทนี้ไม่ได้อยู่ระหว่างระงับ จึงบันทึกผลตัดสินไม่ได้', 'error');
        return;
    }

    const activeRoom = state.rooms.find(r => r.id === ticket.roomId);
    if (!activeRoom || activeRoom.escrowStatus !== 'suspended' || !activeRoom.hasDispute) {
        showToast('สถานะดีลไม่ตรงกับข้อพิพาท กรุณาตรวจสอบข้อมูลก่อนตัดสิน', 'error');
        return;
    }
    if (!Number.isFinite(ticket.amount) || ticket.amount <= 0 ||
        !Number.isFinite(activeRoom.escrowAmount) || activeRoom.escrowAmount !== ticket.amount) {
        showToast('ยอดในดีลไม่ตรงกับตั๋วข้อพิพาท กรุณาตรวจสอบข้อมูลก่อนตัดสิน', 'error');
        return;
    }

    if (confirm('ยืนยันผลตัดสินจำลองนี้หรือไม่? ไม่มีการโอนเงินจริง')) {
            activeRoom.status = 'closed';
            if (verdict === 'refund') {
                ticket.status = 'resolved_refunded';
                activeRoom.escrowStatus = 'released';
                activeRoom.escrowMoneyState = 'จำลองผลคืนเงินผู้ซื้อ (ไม่มีเงินจริง)';
                activeRoom.messages.push({
                    sender: 'system',
                    text: `⚖️ [โหมดจำลอง]: บันทึกผลคืนยอด ฿${activeRoom.escrowAmount.toLocaleString()} ให้ผู้ซื้อ ไม่มีการโอนเงินจริง`,
                    timestamp: getFormattedTime(),
                    clientTimestamp: Date.now(),
                    isSystem: true,
                    escrowState: 'released'
                });
            } else {
                ticket.status = 'resolved_released';
                activeRoom.escrowStatus = 'released';
                activeRoom.escrowMoneyState = 'จำลองผลปล่อยยอดผู้ขาย (ไม่มีเงินจริง)';
                activeRoom.messages.push({
                    sender: 'system',
                    text: `⚖️ [โหมดจำลอง]: บันทึกผลปล่อยยอด ฿${activeRoom.escrowAmount.toLocaleString()} ให้ผู้ขาย ไม่มีการโอนเงินจริง`,
                    timestamp: getFormattedTime(),
                    clientTimestamp: Date.now(),
                    isSystem: true,
                    escrowState: 'released'
                });
            }
            updateViews();
    }
}

// Reset Simulator
function resetSimulator() {
    if (confirm('คุณต้องการล้างข้อมูลระบบจำลองกลับสู่ค่าเริ่มต้นหรือไม่? (หากเชื่อมต่อ Firebase ข้อมูลบนคลาวด์จะไม่ถูกลบ)')) {
        unsubscribeAllListeners();
        state.rooms = [];
        state.activeRoomId = null;
        state.activeRoomMessages = [];
        state.disputes = [];
        state.kycQueue = [];
        state.activeDisputeId = null;
        
        if (state.loggedInUser) {
            state.loggedInUser.kycStatus = 'unverified';
            initRealtimeListeners();
        }
        updateViews();
        alert('รีเซ็ตระบบจำลองฝั่งเครื่องของคุณสำเร็จ');
    }
}

function formatPriceInput(el) {
    let raw = el.value.replace(/[^0-9]/g, '');
    el.value = raw ? parseInt(raw, 10).toLocaleString('th-TH') : '';
}

let productImageRequest = 0;
let productImagePreparingKey = null;
function handleProductImageUpload(event) {
    const file = event.target.files[0];
    if (!file) return;
    // Replacing a photo invalidates the old offer image and any pending resize,
    // even when the newly selected file is rejected.
    removeProductImage();
    if (!validateImageFile(file)) {
        const status = document.getElementById('proposal-upload-status');
        if (status) status.textContent = 'รูปสินค้าเดิมถูกล้างแล้ว กรุณาเลือก JPG หรือ PNG ไม่เกิน 5MB';
        return;
    }
    const roomId = state.activeRoomId;
    const userId = state.loggedInUser?.id;
    const request = ++productImageRequest;
    productImagePreparingKey = `${userId}:${roomId}`;
    const status = document.getElementById('proposal-upload-status');
    if (status) status.textContent = 'กำลังเตรียมรูปสินค้า…';
    updateProposalUI();
    
    resizeBase64ImageFromFile(file, function(resizedBase64) {
        if (request !== productImageRequest) return;
        productImagePreparingKey = null;
        if (state.activeRoomId !== roomId || state.loggedInUser?.id !== userId) {
            if (status) status.textContent = '';
            updateProposalUI();
            return;
        }
        window.propImageBase64 = resizedBase64;
        const preview = document.getElementById('product-img-preview');
        const wrap = document.getElementById('product-img-preview-wrap');
        const placeholder = document.getElementById('upload-placeholder');
        if (preview) preview.src = resizedBase64;
        if (wrap) wrap.style.display = 'block';
        if (placeholder) placeholder.style.display = 'none';
        if (status) status.textContent = '';
        updateProposalUI();
    }, function() {
        if (request !== productImageRequest) return;
        productImagePreparingKey = null;
        if (state.activeRoomId !== roomId || state.loggedInUser?.id !== userId) {
            if (status) status.textContent = '';
            updateProposalUI();
            return;
        }
        if (status) status.textContent = 'อ่านรูปสินค้าไม่สำเร็จ กรุณาเลือกใหม่';
        showToast('อ่านรูปสินค้าไม่สำเร็จ กรุณาเลือกใหม่', 'error');
        updateProposalUI();
    });
}

function removeProductImage() {
    productImageRequest++;
    productImagePreparingKey = null;
    window.propImageBase64 = null;
    const wrap = document.getElementById('product-img-preview-wrap');
    const placeholder = document.getElementById('upload-placeholder');
    const input = document.getElementById('prop-img-file');
    if (wrap) wrap.style.display = 'none';
    if (placeholder) placeholder.style.display = 'flex';
    if (input) input.value = '';
    const status = document.getElementById('proposal-upload-status');
    if (status) status.textContent = '';
    updateProposalUI();
}

function updateWordCount() {
    const desc = document.getElementById('prop-desc');
    const counter = document.getElementById('prop-desc-wordcount');
    if (!desc || !counter) return;
    const words = desc.value.trim().split(/\s+/).filter(w => w.length > 0);
    counter.textContent = words.length + ' คำ';
    counter.style.color = 'var(--text-muted)';
}

function getCategoryEmoji(cat) {
    const map = { game:'🎮', gadget:'📱', fashion:'👕', shoes:'👟', collectible:'🏆', book:'📚', electronics:'🔌', beauty:'💄', sport:'⚽', vehicle:'🚗', digital:'💻', other:'📦' };
    return map[cat] || '📦';
}

function showProposalDetail(propJson) {
    try {
        const prop = JSON.parse(propJson);
        const categoryLabels = {
            game:'🎮 ไอดีเกม', gadget:'📱 อุปกรณ์ไอที', fashion:'👕 เสื้อผ้า',
            shoes:'👟 รองเท้า', collectible:'🏆 ของสะสม', book:'📚 หนังสือ',
            electronics:'🔌 เครื่องใช้ไฟฟ้า', beauty:'💄 เครื่องสำอาง',
            sport:'⚽ กีฬา', vehicle:'🚗 รถยนต์', digital:'💻 ดิจิทัล', other:'📦 อื่นๆ'
        };
        const catLabel = escapeHtml(categoryLabels[prop.category] || prop.category || 'สินค้าทั่วไป');
        const safeProductImage = safeChatImageSource(prop.imageBase64);
        const imgHtml = safeProductImage
            ? `<img src="${safeProductImage}" alt="product" style="max-width:100%;max-height:260px;border-radius:12px;object-fit:contain;margin-bottom:15px;display:block;margin-left:auto;margin-right:auto;">`
            : `<div style="font-size:72px;text-align:center;padding:20px;">${getCategoryEmoji(prop.category)}</div>`;
        document.getElementById('modal-product-detail-body').innerHTML = `
            <div>${imgHtml}</div>
            <h3 style="margin-bottom:8px;font-size:18px;">${escapeHtml(prop.name)}</h3>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:15px;">
                <span style="padding:4px 10px;border-radius:20px;background:var(--surface-2,#f0f4f8);font-size:12px;">${catLabel}</span>
                <span style="padding:4px 12px;border-radius:20px;background:var(--surface-2);border:1px solid var(--border);color:var(--text-main);font-size:13px;font-weight:700;">฿${Number(prop.price).toLocaleString()}</span>
            </div>
            <p style="white-space:pre-wrap;line-height:1.8;color:var(--text-muted);font-size:14px;">${prop.desc ? escapeHtml(prop.desc) : 'ไม่มีรายละเอียดเพิ่มเติม'}</p>
        `;
        document.getElementById('modal-product-detail').style.display = 'flex';
    } catch(e) { console.error(e); }
}

function openBankAccountModal() {
    if (isFirebaseEnabled) {
        showToast('ยังไม่รับข้อมูลบัญชีธนาคาร: ต้องมีผู้ให้บริการโอนเงินที่อนุมัติและตรวจความปลอดภัยก่อน', 'warning');
        return;
    }
    openModal('modal-bank-account');
}

function submitBankAccount() {
    if (isFirebaseEnabled) {
        showToast('ยังไม่รับข้อมูลบัญชีธนาคารในระบบออนไลน์', 'warning');
        return;
    }
    if (!state.loggedInUser) return;
    const bank = document.getElementById('bank-name-select').value;
    const num = document.getElementById('bank-account-number').value.replace(/\D/g, '');
    const name = document.getElementById('bank-account-name').value.trim();
    if (!/^\d{10,12}$/.test(num) || !name) { showToast('กรุณากรอกชื่อและเลขบัญชี 10–12 หลักให้ถูกต้อง', 'error'); return; }
    state.loggedInUser.bankInfo = { bank, accountNumber: num, accountName: name };
    closeModal('modal-bank-account');
    updateBankInfoDisplay();
    showToast('บันทึกบัญชีสำหรับโหมดจำลองในเครื่องแล้ว ไม่มีการโอนเงินจริง', 'success');
}

function updateBankInfoDisplay() {
    const bi = state.loggedInUser && state.loggedInUser.bankInfo;
    const box = document.getElementById('dashboard-bank-info');
    const detail = document.getElementById('bank-info-display');
    if (isFirebaseEnabled) {
        if (box) box.style.display = 'none';
        return;
    }
    if (bi && box && detail) {
        box.style.display = 'block';
        const masked = String(bi.accountNumber || '').replace(/\D/g, '').replace(/.(?=.{4})/g, '•');
        detail.innerHTML = `
            <span>ธนาคาร</span> ${escapeHtml(bi.bank)}<br>
            <span>ชื่อบัญชี</span> ${escapeHtml(bi.accountName)}<br>
            <span>เลขบัญชี</span> ${escapeHtml(masked)}
        `;
    } else if (box) {
        box.style.display = 'none';
    }
}

// Spec 1.3.1.9: seller must attach a real photo of the item's condition
// before shipping; stored as dispute evidence.
let shipEvidenceRequest = 0;
let sellerShipEvidenceKey = null;
let trackingSubmitting = false;
function clearShipEvidence() {
    shipEvidenceRequest++;
    sellerShipEvidenceBase64 = null;
    sellerShipEvidenceKey = null;
    const input = document.getElementById('ship-evidence-file-input');
    const wrap = document.getElementById('ship-evidence-preview-wrap');
    const label = document.getElementById('ship-evidence-btn-label');
    if (input) input.value = '';
    if (wrap) wrap.style.display = 'none';
    if (label) label.textContent = 'แนบภาพสภาพสินค้า';
}
function handleShipEvidenceSelect(event) {
    if (isFirebaseEnabled) {
        showToast('ยังแนบภาพจัดส่งไม่ได้: ต้องยืนยันรับชำระจากผู้ให้บริการที่เซิร์ฟเวอร์ก่อน', 'warning');
        return;
    }
    const file = event.target.files[0];
    if (!file) return;
    clearShipEvidence();
    if (!validateImageFile(file)) return;
    const key = `${state.loggedInUser?.id}:${state.activeRoomId}`;
    const request = shipEvidenceRequest;
    const label = document.getElementById('ship-evidence-btn-label');
    if (label) label.textContent = 'กำลังเตรียมภาพ…';
    resizeBase64ImageFromFile(file, function(resizedBase64) {
        if (request !== shipEvidenceRequest || key !== `${state.loggedInUser?.id}:${state.activeRoomId}`) return;
        sellerShipEvidenceBase64 = resizedBase64;
        sellerShipEvidenceKey = key;
        const wrap = document.getElementById('ship-evidence-preview-wrap');
        const img = document.getElementById('ship-evidence-preview-img');
        if (img) img.src = resizedBase64;
        if (wrap) wrap.style.display = 'block';
        if (label) label.textContent = 'เปลี่ยนภาพสภาพสินค้า';
    }, function() {
        if (request !== shipEvidenceRequest || key !== `${state.loggedInUser?.id}:${state.activeRoomId}`) return;
        if (label) label.textContent = 'แนบภาพสภาพสินค้า';
        showToast('อ่านภาพไม่สำเร็จ กรุณาเลือกใหม่', 'error');
    });
}

async function submitTrackingNumber() {
    if (trackingSubmitting) return;
    if (isFirebaseEnabled) {
        showToast('ยังแจ้งจัดส่งไม่ได้: ต้องยืนยันรับชำระจากผู้ให้บริการที่เซิร์ฟเวอร์ก่อน', 'warning');
        return;
    }
    const activeRoom = state.rooms.find(r => r.id === state.activeRoomId);
    if (!activeRoom) return;
    const userId = state.loggedInUser?.id;
    if (activeRoom.sellerId !== userId || activeRoom.escrowStatus !== 'held' || activeRoom.trackingNumber) {
        showToast('ดีลนี้ไม่เปิดให้แจ้งจัดส่ง', 'warning');
        return;
    }
    const carrier = document.getElementById('tracking-carrier').value;
    const number = document.getElementById('tracking-number').value.trim();
    if (!number) { showToast('❌ กรุณากรอกเลขพัสดุ', 'error'); return; }
    if (!sellerShipEvidenceBase64 || sellerShipEvidenceKey !== `${userId}:${activeRoom.id}`) { showToast('📸 กรุณาแนบภาพสภาพสินค้าของดีลนี้ก่อนแจ้งจัดส่ง', 'error'); return; }
    const carrierLabels = { flash:'Flash Express', jt:'J&T Express', thpost:'ไปรษณีย์ไทย', kerry:'Kerry Express', dhl:'DHL', scg:'SCG Express', digital:'ส่งมอบดิจิทัล' };
    const carrierName = carrierLabels[carrier] || carrier;
    const trackMsg = { sender: 'system', text: `📦 [โหมดจำลอง] ผู้ขายแจ้งเลขพัสดุ | ขนส่ง: ${carrierName} | เลขพัสดุ: ${number}`, timestamp: getFormattedTime(), clientTimestamp: Date.now(), isSystem: true };
    // Post the seller's condition-before-shipping photo as a regular chat message
    // (sender = seller) so it renders inline and is retrievable as dispute evidence.
    const evidenceMsg = { sender: state.loggedInUser.id, text: '📸 ภาพสภาพสินค้าก่อนจัดส่ง', image: sellerShipEvidenceBase64, timestamp: getFormattedTime(), clientTimestamp: Date.now() + 1 };
    const button = document.getElementById('btn-submit-tracking');
    const originalLabel = button?.innerHTML;
    trackingSubmitting = true;
    if (button) { button.disabled = true; button.innerHTML = 'กำลังบันทึก…'; }
    try {
        activeRoom.messages.push(trackMsg, evidenceMsg);
        state.activeRoomMessages = activeRoom.messages;
        renderActiveChatMessagesUI();
        activeRoom.trackingNumber = number;
        activeRoom.trackingCarrier = carrier;
        activeRoom.shipEvidenceImg = evidenceMsg.image;
        if (state.activeRoomId === activeRoom.id && state.loggedInUser?.id === userId) {
            clearShipEvidence();
            const tf = document.getElementById('seller-tracking-form');
            if (tf) tf.style.display = 'none';
        }
        showToast('📦 แจ้งเลขพัสดุและภาพสภาพสินค้าเรียบร้อยแล้ว', 'success');
    } catch (err) {
        console.error('Submitting tracking failed:', err);
        showToast('บันทึกเลขพัสดุไม่สำเร็จ ข้อมูลยังอยู่ กรุณาลองอีกครั้ง', 'error');
    } finally {
        trackingSubmitting = false;
        if (button) { button.disabled = false; button.innerHTML = originalLabel; }
    }
}

function toggleArchiveDispute(disputeId) {
    if (!state.archivedDisputes) state.archivedDisputes = [];
    const idx = state.archivedDisputes.indexOf(disputeId);
    if (idx > -1) { state.archivedDisputes.splice(idx, 1); showToast('นำตั๋วกลับมาแล้ว', 'success'); }
    else { state.archivedDisputes.push(disputeId); showToast('เก็บตั๋วเรียบร้อย', 'success'); }
    renderAdminPanel();
}

function toggleArchivedDisputes() {
    state.showArchivedDisputes = !state.showArchivedDisputes;
    const label = document.getElementById('dispute-archive-btn-label');
    if (label) label.textContent = state.showArchivedDisputes ? 'ดูที่ยังเปิดอยู่' : 'ดูที่เก็บแล้ว';
    renderAdminPanel();
}

let proposalRejectingKey = null;
async function rejectProposal(roomId, msgTimestamp) {
    const room = state.rooms.find(r => r.id === roomId);
    if (!room || roomId !== state.activeRoomId || room.buyerId !== state.loggedInUser?.id) return;
    if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
        showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนปฏิเสธข้อเสนอ', 'error');
        return;
    }
    if (isFirebaseEnabled && chatMessagesLoadState !== 'ready') {
        showToast('รอโหลดประวัติข้อเสนอให้สำเร็จก่อนปฏิเสธ กรุณาลองใหม่ในแชท', 'error');
        return;
    }
    const sessionUser = state.loggedInUser;
    if (room.escrowStatus !== 'none' || room.status === 'closed' || state.closedRooms.includes(roomId)) return;
    const rejectKey = `${roomId}:${msgTimestamp}`;
    if (proposalRejectingKey === rejectKey) return;
    const msgs = isFirebaseEnabled ? state.activeRoomMessages : room.messages;
    const matches = (msgs || []).filter(m => m?.sender === room.sellerId && m.isProposal && Number.isFinite(m.clientTimestamp) && m.clientTimestamp > 0 && m.clientTimestamp === msgTimestamp);
    if (matches.length > 1) {
        showToast('พบข้อเสนอที่มีเวลาอ้างอิงซ้ำกัน กรุณาโหลดแชทใหม่ก่อนปฏิเสธ', 'error');
        return;
    }
    const targetMsg = matches[0];
    if (!targetMsg?.proposal || targetMsg.proposal.rejected) return;
    const rejectMsg = { 
        sender: 'system', 
        text: '❌ ผู้ซื้อยกเลิกข้อเสนอราคานี้แล้ว กรุณาเจรจาและส่งข้อเสนอใหม่', 
        timestamp: getFormattedTime(), 
        clientTimestamp: Date.now(), 
        isSystem: true 
    };
    
    proposalRejectingKey = rejectKey;
    renderActiveChatMessagesUI();
    try {
        if (isFirebaseEnabled) {
            if (!db || !targetMsg.id) throw new Error('Proposal document unavailable');
            const messages = db.collection('rooms').doc(roomId).collection('messages');
            const batch = db.batch();
            batch.update(messages.doc(targetMsg.id), { 'proposal.rejected': true });
            batch.set(messages.doc(), { ...rejectMsg, serverTimestamp: firebase.firestore.FieldValue.serverTimestamp() });
            await batch.commit();
        }
        if (state.loggedInUser !== sessionUser || state.activeRoomId !== roomId) return;
        targetMsg.proposal.rejected = true;
        if (!isFirebaseEnabled) {
            room.messages.push(rejectMsg);
            state.activeRoomMessages = room.messages;
        }
        closeModal('modal-qr-pay');
        showToast('ปฏิเสธข้อเสนอแล้ว', 'success');
    } catch (err) {
        console.error('Rejecting proposal failed:', err);
        if (state.loggedInUser === sessionUser && state.activeRoomId === roomId) {
            showToast('ปฏิเสธข้อเสนอไม่สำเร็จ กรุณาลองอีกครั้ง', 'error');
        }
    } finally {
        if (proposalRejectingKey === rejectKey) proposalRejectingKey = null;
        if (state.loggedInUser === sessionUser && state.activeRoomId === roomId) renderActiveChatMessagesUI();
    }
}

// Compress any image file to tiny width/height (max 500px) and 0.6 quality JPEG to keep it under 30KB
// This prevents Firestore document maximum size limit (1MB) errors when storing base64.
// Spec 1.3.2.2: accept JPG/JPEG/PNG only, max 5MB per file. Shared by every
// image-upload flow (KYC, shipping/receipt evidence, chat images, proposals).
function validateImageFile(file) {
    const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png'];
    if (!allowedTypes.includes(file.type)) {
        showToast('❌ รองรับเฉพาะไฟล์ JPG, JPEG หรือ PNG เท่านั้น', 'error');
        return false;
    }
    if (file.size > 5 * 1024 * 1024) {
        showToast('❌ ไฟล์ใหญ่เกิน 5MB', 'error');
        return false;
    }
    return true;
}

function resizeBase64ImageFromFile(file, callback, onError = () => {}) {
    let reader;
    try {
        reader = new FileReader();
    } catch (err) {
        onError(err);
        return;
    }
    reader.onload = function(e) {
        let img;
        try {
            img = new Image();
        } catch (err) {
            onError(err);
            return;
        }
        img.onload = function() {
            try {
            const canvas = document.createElement('canvas');
            let width = img.width;
            let height = img.height;
            if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
                throw new Error('Invalid image dimensions');
            }
            const max_size = 500;
            if (width > height) {
                if (width > max_size) {
                    height *= max_size / width;
                    width = max_size;
                }
            } else {
                if (height > max_size) {
                    width *= max_size / height;
                    height = max_size;
                }
            }
            canvas.width = width;
            canvas.height = height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0, width, height);
            const dataUrl = canvas.toDataURL('image/jpeg', 0.6);
            if (typeof dataUrl !== 'string' || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(dataUrl)) {
                throw new Error('Invalid resized image');
            }
            callback(dataUrl);
            } catch (err) { onError(err); }
        };
        img.onerror = onError;
        try { img.src = e.target.result; } catch (err) { onError(err); }
    };
    reader.onerror = onError;
    try { reader.readAsDataURL(file); } catch (err) { onError(err); }
}

function deleteRoom(roomId) {
    document.querySelectorAll('.deal-context-menu').forEach(m => m.remove());

    if (isFirebaseEnabled) {
        showToast('ลบดีลบนคลาวด์ไม่ได้: ต้องเก็บประวัติแชทและหลักฐานข้อพิพาทไว้ตรวจสอบ', 'warning');
        return;
    }

    const room = state.rooms.find(r => r.id === roomId);
    if (!room || ![room.buyerId, room.sellerId].includes(state.loggedInUser?.id)) {
        showToast('บัญชีนี้ไม่มีสิทธิ์ลบดีลนี้', 'error');
        return;
    }
    if (room && (room.escrowStatus === 'held' || room.escrowStatus === 'suspended')) {
        showToast('❌ ไม่สามารถลบดีลที่มีเงินกักเก็บอยู่ในระบบ Escrow ได้ กรุณาปล่อยเงินหรือแก้ไขข้อพิพาทให้เสร็จก่อน', 'error');
        return;
    }

    if (confirm('ลบดีลจำลองและแชทในเครื่องนี้ถาวรหรือไม่?\n\nประวัติข้อความและรูปภาพจำลองของดีลนี้จะกู้คืนไม่ได้')) {
        
        if (state.activeRoomId === roomId) {
            state.activeRoomId = null;
        }

        // Clean up from local preferences lists too
        let preferenceCleanupFailed = false;
        const cleanPref = (key) => {
            if (!state.loggedInUser) return;
            try {
                const stored = localStorage.getItem(key);
                if (stored) {
                    const arr = JSON.parse(stored);
                    if (!Array.isArray(arr)) throw new Error('Invalid preference list');
                    localStorage.setItem(key, JSON.stringify(arr.filter(id => id !== roomId)));
                }
            } catch (_) {
                preferenceCleanupFailed = true;
            }
        };
        const uid = state.loggedInUser ? state.loggedInUser.id : '';
        cleanPref(`flixo_archived_rooms_${uid}`);
        cleanPref(`flixo_pinned_rooms_${uid}`);
        cleanPref(`flixo_closed_rooms_${uid}`);
        cleanPref(`flixo_deleted_rooms_${uid}`);
        
        state.archivedRooms = state.archivedRooms.filter(id => id !== roomId);
        state.pinnedRooms = state.pinnedRooms.filter(id => id !== roomId);
        state.closedRooms = state.closedRooms.filter(id => id !== roomId);
        state.deletedRooms = state.deletedRooms.filter(id => id !== roomId);

        state.rooms = state.rooms.filter(r => r.id !== roomId);
        state.disputes = state.disputes.filter(d => d.roomId !== roomId);

        showToast('🗑 ลบข้อมูลดีลจำลองถาวรเรียบร้อยแล้ว', 'success');
        if (preferenceCleanupFailed) showToast('ลบดีลแล้ว แต่ล้างรายการส่วนตัวในเบราว์เซอร์ไม่ครบ', 'warning');
        renderDealsSidebar();
        updateViews();
    }
}


function isActionablePendingProposal(message, sellerId) {
    const prop = message?.proposal;
    return message?.sender === sellerId && message.isProposal && !prop?.rejected &&
        typeof prop?.name === 'string' && !!prop.name.trim() &&
        typeof prop.desc === 'string' && !!prop.desc.trim() &&
        typeof prop.category === 'string' && !!prop.category.trim() &&
        Number.isFinite(Number(prop.price)) && Number(prop.price) > 0 &&
        Number.isFinite(message.clientTimestamp) && message.clientTimestamp > 0 &&
        typeof prop.imageBase64 === 'string' && /^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/.test(prop.imageBase64);
}

function updateProposalUI() {
    const activeRoom = state.rooms.find(r => r.id === state.activeRoomId);
    if (!activeRoom) return;
    const sendBtn = document.querySelector('#seller-panel button[onclick="sendProductProposal()"]');
    if (!sendBtn) return;
    if (activeRoom.escrowStatus !== 'none' || activeRoom.status === 'closed' || state.closedRooms.includes(activeRoom.id)) {
        sendBtn.disabled = true;
        sendBtn.innerHTML = '<i class="fa-solid fa-lock"></i> ดีลนี้ไม่เปิดรับข้อเสนอ';
        return;
    }
    if (proposalSending || productImagePreparingKey === `${state.loggedInUser?.id}:${activeRoom.id}`) {
        sendBtn.disabled = true;
        sendBtn.innerHTML = proposalSending ? '<i class="fa-solid fa-spinner fa-spin"></i> กำลังส่ง...' : '<i class="fa-solid fa-spinner fa-spin"></i> กำลังเตรียมรูป...';
        return;
    }
    if (isFirebaseEnabled && chatMessagesLoadState !== 'ready') {
        sendBtn.disabled = true;
        sendBtn.innerHTML = chatMessagesLoadState === 'loading'
            ? '<i class="fa-solid fa-spinner fa-spin"></i> กำลังโหลดข้อเสนอ…'
            : '<i class="fa-solid fa-triangle-exclamation"></i> โหลดข้อเสนอไม่สำเร็จ ลองใหม่ในแชท';
        return;
    }
    
    const activeMessages = isFirebaseEnabled ? (state.activeRoomMessages || []) : (activeRoom.messages || []);
    const hasPendingProposal = activeMessages.some(m => isActionablePendingProposal(m, activeRoom.sellerId));
    
    if (activeRoom.escrowStatus === 'none' && hasPendingProposal) {
        sendBtn.disabled = true;
        sendBtn.innerHTML = '<i class="fa-solid fa-clock"></i> รอผู้ซื้อตอบรับข้อเสนอ';
    } else if (activeRoom.escrowStatus === 'none') {
        sendBtn.disabled = false;
        sendBtn.innerHTML = '<i class="fa-solid fa-paper-plane"></i> ส่งข้อเสนอไปยังแชท';
    }
}
// This local check only catches listed phrases. Server-side moderation is
// required before it can enforce a platform-wide chat policy.
async function checkMessageFilter(text) {
    const regexPattern = /โอนนอก|โอนตรง|โอนบัญชีตรง|นอกระบบ|ไม่ผ่านคนกลาง|โอนให้เลย|โอนก่อน|โอนวอเลทตรง|ควย|หี|สัส|สัตว์|เหี้ย|อีดอก|กะหรี่|หน้าหี|พ่องตาย|พ่อมึงตาย|แม่มึงตาย|ควาย|สันดาน|แม่ง|เย็ด|ค\.ย|ค_ย|ห_ี|ส_ส|ตุ๊ด|แต๋ว|กระเทย|ขี้เรื้อน|ชั้นต่ำ|ต่ำตม|เจ๊ก|ลาว/i;
    return !regexPattern.test(String(text || '').replace(/\s+/g, ''));
}

// Spec 1.3.1.2.3: 5 warnings locks THIS chat room for 15 minutes (roomId is
// required so the counter/lock don't leak across a user's other deals).
function handleChatWarning(roomId) {
    const userId = state.loggedInUser.id;
    const scopeKey = `${userId}_${roomId}`;
    const warningsKey = "flixo_chat_warnings_" + scopeKey;
    const banKey = "flixo_chat_banned_until_" + scopeKey;

    let warnings = parseInt(localStorage.getItem(warningsKey) || '0');
    warnings += 1;

    if (warnings >= 5) {
        const banUntil = Date.now() + 15 * 60 * 1000;
        localStorage.setItem(banKey, banUntil.toString());
        localStorage.setItem(warningsKey, '0');
        showToast('🚫 ห้องแชทนี้ถูกระงับ 15 นาที เนื่องจากละเมิดกฎซ้ำซาก', 'error');
        renderDealChatWindow();
    } else {
        localStorage.setItem(warningsKey, warnings.toString());
        showToast('⚠️ คำเตือน: ตรวจพบคำพูดไม่เหมาะสมหรือผิดกฎ (ครั้งที่ ' + warnings + '/5) หากครบ 5 ครั้งจะถูกระงับห้องแชทนี้', 'warning');
    }
}

function changeGuideTab(tabId) {
    document.querySelectorAll('.guide-tab-btn').forEach(btn => btn.classList.remove('active'));
    document.querySelectorAll('.guide-tab-content').forEach(content => content.style.display = 'none');
    
    const targetBtn = document.getElementById(`guide-tab-btn-${tabId}`);
    const targetContent = document.getElementById(`guide-content-${tabId}`);
    
    if (targetBtn) targetBtn.classList.add('active');
    if (targetContent) targetContent.style.display = 'block';
}

// ==========================================================================
// Custom Partner Nickname Helpers (User Local Alias)
// ==========================================================================

function getPartnerNickname(roomId, partnerId) {
    if (!state.loggedInUser) return null;
    const storageKey = `flixo_nicknames_${state.loggedInUser.id}`;
    try {
        const data = JSON.parse(localStorage.getItem(storageKey) || '{}');
        return data[roomId] || data[partnerId] || null;
    } catch (e) {
        return null;
    }
}

function savePartnerNickname(roomId, partnerId, nickname) {
    if (!state.loggedInUser) return false;
    const storageKey = `flixo_nicknames_${state.loggedInUser.id}`;
    try {
        const data = JSON.parse(localStorage.getItem(storageKey) || '{}');
        if (nickname && nickname.trim()) {
            data[roomId] = nickname.trim();
            data[partnerId] = nickname.trim();
        } else {
            delete data[roomId];
            delete data[partnerId];
        }
        localStorage.setItem(storageKey, JSON.stringify(data));
    } catch (e) {
        console.error("Error saving nickname:", e);
        return false;
    }
    updateViews();
    return true;
}

function openRenamePartnerModal(roomId) {
    document.querySelectorAll('.deal-context-menu').forEach(m => m.remove());
    if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
        showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนตั้งชื่อคู่ค้า', 'error');
        return;
    }
    const room = state.rooms.find(r => r.id === roomId);
    if (!room || ![room.buyerId, room.sellerId].includes(state.loggedInUser?.id)) {
        showToast('บัญชีนี้ไม่มีสิทธิ์ตั้งชื่อคู่ค้าของดีลนี้', 'error');
        return;
    }
    
    const isBuyer = room.buyerId === state.loggedInUser.id;
    const partnerId = isBuyer ? room.sellerId : room.buyerId;
    const currentNick = getPartnerNickname(room.id, partnerId) || '';
    
    const input = document.getElementById('rename-partner-input');
    const roomIdEl = document.getElementById('rename-partner-room-id');
    
    if (input) input.value = currentNick;
    if (roomIdEl) {
        roomIdEl.value = roomId;
        roomIdEl.dataset.openedBy = state.loggedInUser.id;
    }
    
    openModal('modal-rename-partner');
    setTimeout(() => { if (input) input.focus(); }, 100);
}

function handleRenamePartnerKeypress(event) {
    if (event.key === 'Enter') {
        submitPartnerNickname();
    }
}

function submitPartnerNickname() {
    if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
        closeModal('modal-rename-partner');
        showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนตั้งชื่อคู่ค้า', 'error');
        return;
    }
    const roomIdEl = document.getElementById('rename-partner-room-id');
    if (!roomIdEl) return;
    const roomId = roomIdEl.value;
    const input = document.getElementById('rename-partner-input');
    const room = state.rooms.find(r => r.id === roomId);
    if (!room || ![room.buyerId, room.sellerId].includes(state.loggedInUser?.id) ||
        (roomIdEl.dataset.openedBy && roomIdEl.dataset.openedBy !== state.loggedInUser.id)) {
        closeModal('modal-rename-partner');
        showToast('ดีลหรือสิทธิ์บัญชีเปลี่ยนแล้ว กรุณาเปิดดีลใหม่ก่อนตั้งชื่อคู่ค้า', 'error');
        return;
    }
    
    const isBuyer = room.buyerId === state.loggedInUser.id;
    const partnerId = isBuyer ? room.sellerId : room.buyerId;
    const nickname = input ? input.value : '';
    
    if (!savePartnerNickname(roomId, partnerId, nickname)) {
        showToast('บันทึกชื่อคู่ค้าไม่สำเร็จ กรุณาลองใหม่', 'error');
        return;
    }
    closeModal('modal-rename-partner');
    showToast('✅ บันทึกชื่อตั้งเองเรียบร้อยแล้ว (เห็นเฉพาะคุณ)', 'success');
}

function clearPartnerNickname() {
    if (isFirebaseEnabled && (!auth?.currentUser || auth.currentUser.isAnonymous || auth.currentUser.uid !== state.sessionAuthUid)) {
        closeModal('modal-rename-partner');
        showToast('เซสชันเปลี่ยนแล้ว กรุณาเข้าสู่ระบบอีกครั้งก่อนคืนชื่อคู่ค้า', 'error');
        return;
    }
    const roomIdEl = document.getElementById('rename-partner-room-id');
    if (!roomIdEl) return;
    const roomId = roomIdEl.value;
    const room = state.rooms.find(r => r.id === roomId);
    if (!room || ![room.buyerId, room.sellerId].includes(state.loggedInUser?.id) ||
        (roomIdEl.dataset.openedBy && roomIdEl.dataset.openedBy !== state.loggedInUser.id)) {
        closeModal('modal-rename-partner');
        showToast('ดีลหรือสิทธิ์บัญชีเปลี่ยนแล้ว กรุณาเปิดดีลใหม่ก่อนคืนชื่อคู่ค้า', 'error');
        return;
    }
    
    const isBuyer = room.buyerId === state.loggedInUser.id;
    const partnerId = isBuyer ? room.sellerId : room.buyerId;
    
    if (!savePartnerNickname(roomId, partnerId, '')) {
        showToast('คืนค่าชื่อคู่ค้าไม่สำเร็จ กรุณาลองใหม่', 'error');
        return;
    }
    closeModal('modal-rename-partner');
    showToast('🔄 คืนค่าเป็นชื่อเดิมเรียบร้อยแล้ว', 'info');
}

/* ================= GLOBAL MODAL HELPERS ================= */
function openModal(modalId) {
    const el = document.getElementById(modalId);
    if (el) el.style.display = 'flex';
}

function closeModal(modalId) {
    const el = document.getElementById(modalId);
    if (el) el.style.display = 'none';
    if (modalId === 'modal-qr-pay') {
        window.pendingPaymentRoomId = null;
        window.pendingPaymentAmount = null;
    }
    if (modalId === 'modal-kyc-review') clearKycEvidence();
}

/* ================= PDPA & TERMS WIZARD LOGIC ================= */
let currentConsentStep = 1;

function openConsentWizard(step = 1) {
    const modal = document.getElementById('modal-pdpa-policy');
    if (modal) {
        modal.style.display = 'flex';
    }
    goToConsentStep(step);
}

function goToConsentStep(step) {
    currentConsentStep = step;
    const step1El = document.getElementById('consent-step-1');
    const step2El = document.getElementById('consent-step-2');
    const titleEl = document.getElementById('consent-wizard-title');
    const badgeEl = document.getElementById('consent-step-badge');
    const btnPrev = document.getElementById('btn-consent-prev');
    const btnNext = document.getElementById('btn-consent-next');
    const btnFinish = document.getElementById('btn-consent-finish');

    if (step === 1) {
        if (step1El) step1El.style.display = 'block';
        if (step2El) step2El.style.display = 'none';
        if (step1El) step1El.scrollTop = 0;
        if (titleEl) titleEl.innerText = 'ขั้นตอนที่ 1/2: ข้อตกลงการใช้งาน (Terms)';
        if (badgeEl) badgeEl.innerText = 'ขั้นตอน 1 / 2';
        if (btnPrev) btnPrev.style.display = 'none';
        if (btnNext) btnNext.style.display = 'inline-flex';
        if (btnFinish) btnFinish.style.display = 'none';
    } else {
        if (step1El) step1El.style.display = 'none';
        if (step2El) step2El.style.display = 'block';
        if (step2El) step2El.scrollTop = 0;
        if (titleEl) titleEl.innerText = 'ขั้นตอนที่ 2/2: นโยบายความเป็นส่วนตัว (PDPA)';
        if (badgeEl) badgeEl.innerText = 'ขั้นตอน 2 / 2';
        if (btnPrev) btnPrev.style.display = 'inline-flex';
        if (btnNext) btnNext.style.display = 'none';
        if (btnFinish) btnFinish.style.display = 'inline-flex';
    }
}

function finishConsentWizard() {
    const chk = document.getElementById('chk-pdpa-consent');
    if (chk) {
        chk.checked = true;
    }
    toggleLoginButtonsState();

    try {
        localStorage.setItem('flixo_pdpa_consent_v1', JSON.stringify({
            accepted: true,
            timestamp: new Date().toISOString()
        }));
    } catch(e) {}

    if (state.loggedInUser) {
        state.loggedInUser.pdpaAccepted = true;
        if (isFirebaseEnabled && db) {
            db.collection('users').doc(state.loggedInUser.id).update({
                pdpaAccepted: true,
                pdpaAcceptedAt: firebase.firestore.FieldValue.serverTimestamp()
            }).catch(e => console.error("Error saving PDPA:", e));
        }
    }

    closeModal('modal-pdpa-policy');
    showToast('🛡️ ยอมรับข้อตกลงและนโยบาย PDPA เรียบร้อยแล้ว สามารถเข้าสู่ระบบได้เลยครับ', 'success');
}

function cancelConsentWizard() {
    closeModal('modal-pdpa-policy');
}
