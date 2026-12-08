import {
    onAuthStateChanged,
    signOut
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";
import {
    doc,
    getDoc
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db } from "./firebase/client.js";
const status = document.getElementById("status");

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        window.location.href = "/";
        return;
    }

    try {
        const userSnapshot = await getDoc(doc(db, "users", user.uid));
        const profile = userSnapshot.exists() ? userSnapshot.data() : null;
        const suspendedUntil = profile?.suspendedUntil?.toDate
            ? profile.suspendedUntil.toDate()
            : profile?.suspendedUntil
                ? new Date(profile.suspendedUntil)
                : null;
        const active = profile?.suspended === true &&
            (!profile.suspendedUntil ||
                !Number.isFinite(suspendedUntil?.getTime()) ||
                suspendedUntil.getTime() > Date.now());
        if (!active) {
            window.location.href = "/";
        }
    } catch (error) {
        status.textContent =
            `停止状態を確認できませんでした: ${error.message}`;
    }
});

document.getElementById("signOut").addEventListener("click", async () => {
    const button = document.getElementById("signOut");
    button.disabled = true;
    try {
        await signOut(auth);
        window.location.href = "/";
    } catch (error) {
        status.textContent = `ログアウトに失敗しました: ${error.message}`;
        button.disabled = false;
    }
});
