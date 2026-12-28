import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.8.0/firebase-auth.js";

const config = {
  apiKey: "AIzaSyACO46sTJQffwsQJfFN9cqYa_oDKG14AfQ",
  authDomain: "hemafrica.com",
  projectId: "hem-platform",
  storageBucket: "hem-platform.firebasestorage.app",
  messagingSenderId: "846707696620",
  appId: "1:846707696620:web:a64a8423f12f0e739816c9"
};

const app = getApps().length ? getApp() : initializeApp(config);
const auth = getAuth(app);
const link = document.getElementById("hemAccountNav");
const avatar = document.getElementById("hemAccountAvatar");
const label = document.getElementById("hemAccountLabel");

if (link && avatar && label) {
  onAuthStateChanged(auth, (user) => {
    if (!user) {
      link.classList.remove("signed-in");
      link.setAttribute("aria-label", "Sign in to your HEM Account");
      avatar.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8" r="3.6"></circle><path d="M4.8 20c.6-3.6 3.2-5.5 7.2-5.5s6.6 1.9 7.2 5.5"></path></svg>';
      label.textContent = "Sign in";
      return;
    }

    const name = String(user.displayName || user.email || "HEM Account").trim();
    const initials = name.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map(part => part[0]).join("").toUpperCase() || "H";
    link.classList.add("signed-in");
    link.setAttribute("aria-label", "Signed in to HEM Account. Open your profile.");
    avatar.textContent = initials;
    label.textContent = "My account";
  });
}
