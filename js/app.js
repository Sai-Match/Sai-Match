import { auth, db, storage } from "./firebase/client.js";
import { createGroupSuggestions } from "./modules/group-suggestions.js";
import {
    GENDER_LABELS,
    MATCHES_PER_PAGE,
    MAX_MESSAGES_PER_USER,
    MODE_CONFIG
} from "./modules/app-config.js";
import {
    compressProfileImage,
    getModerationWords,
    formatTags,
    maskInappropriateText,
    maskModeProfile,
    maskUserProfile,
    normalizeGrade,
    setModerationWords
} from "./modules/profile-utils.js";
import {
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    signOut,
    onAuthStateChanged
}
from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

import {
    doc,
    setDoc,
    updateDoc,
    getDoc,
    collection,
    getDocs,
    addDoc,
    deleteDoc,
    query,
    where,
    arrayUnion,
    orderBy,
    onSnapshot,
    runTransaction
}
from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";

import {
    ref,
    uploadBytes,
    getDownloadURL
}
from "https://www.gstatic.com/firebasejs/11.10.0/firebase-storage.js";

let registrationInProgress = false;
let users = [];
let currentIndex = 0;
let currentMode = null;
let activeMatch = null;
let unsubscribeMessages = null;
let unsubscribeActiveMatch = null;
let unsubscribeBlockStatus = [];
let chatBlocked = false;
let matchesWithProfiles = [];
let currentMatchPage = 0;
let matchProfileLoadId = 0;
let matchProfileBackPage = "matchListPage";
let unsubscribeModerationSettings = null;



async function refreshModerationWords() {
    const snapshot = await getDoc(doc(db, "settings", "moderation"));
    const words = getModerationWords(snapshot);
    setModerationWords(words);
    return words;
}

function listenToModerationSettings() {
    unsubscribeModerationSettings?.();
    unsubscribeModerationSettings = onSnapshot(
        doc(db, "settings", "moderation"),
        (snapshot) => {
            setModerationWords(getModerationWords(snapshot));
        },
        (error) => {
            alert(`NGワードを読み込めませんでした: ${error.message}`);
        }
    );
}




console.log("Firebase接続成功");

function stopListeningToMessages() {
    if (unsubscribeMessages) {
        unsubscribeMessages();
        unsubscribeMessages = null;
    }
    if (unsubscribeActiveMatch) {
        unsubscribeActiveMatch();
        unsubscribeActiveMatch = null;
    }
    unsubscribeBlockStatus.forEach((unsubscribe) => unsubscribe());
    unsubscribeBlockStatus = [];
    chatBlocked = false;
    activeMatch = null;
}


function getBlockDocumentId(fromUserId, toUserId) {
    return `direct_${encodeURIComponent(JSON.stringify([fromUserId, toUserId]))}`;
}

async function isBlockedBetweenUsers(firstUserId, secondUserId) {
    const [firstToSecond, secondToFirst] = await Promise.all([
        getDocs(query(
            collection(db, "blocks"),
            where("fromUserId", "==", firstUserId),
            where("toUserId", "==", secondUserId)
        )),
        getDocs(query(
            collection(db, "blocks"),
            where("fromUserId", "==", secondUserId),
            where("toUserId", "==", firstUserId)
        ))
    ]);
    return !firstToSecond.empty || !secondToFirst.empty;
}


const groupSuggestions = createGroupSuggestions({
    stopListeningToMessages,
    hideModePages,
    showGroupMemberProfile: (userId) => showGroupMemberProfile(userId)
});

function hideModePages() {
    document.getElementById("settingsPage").classList.add("hidden");
    document.getElementById("modeSelectPage").classList.add("hidden");
    Object.values(MODE_CONFIG).forEach(({ profilePageId }) => {
        document.getElementById(profilePageId).classList.add("hidden");
    });
}

// ====================
// 新規登録
// ====================

const registerNoticeAcknowledged = document.getElementById(
    "registerNoticeAcknowledged"
);
registerNoticeAcknowledged.addEventListener("change", () => {
    document.getElementById("registerBtn").disabled =
        !registerNoticeAcknowledged.checked;
});

document
    .getElementById("registerBtn")
    .addEventListener("click", async () => {

        if (!registerNoticeAcknowledged.checked) {
            alert("重要なお知らせを確認してチェックしてください");
            return;
        }

        const email =
            document.getElementById("registerEmail").value;

        const password =
            document.getElementById("registerPassword").value;

        const passwordConfirm =
            document.getElementById("registerPasswordConfirm").value;
        if (password !== passwordConfirm) {
            alert("パスワードが一致しません");
            return;
        }

        registrationInProgress = true;

        try {

            const userCredential =
                await createUserWithEmailAndPassword(
                    auth,
                    email,
                    password
                );

            const user = userCredential.user;

            await setDoc(
                doc(db, "users", user.uid),
                {
                    email: user.email,
                    nickname: "",
                    faculty: "",
                    department: "",
                    gender: "",
                    grade: "",
                    bio: "",
                    tags: [],
                    profileImageUrl: "",
                    createdAt: new Date(),
                    deletionRequested: false,
                    deletionRequestedAt: null
                }
            );

            alert("登録成功");

            document
                .getElementById("registerForm")
                .classList.add("hidden");

            document
                .getElementById("profileForm")
                .classList.remove("hidden");

        } catch (error) {

            registrationInProgress = false;
            alert(error.message);

        }

    });


// ====================
// プロフィール保存
// ====================

document
    .getElementById("saveProfileBtn")
    .addEventListener("click", async () => {

        const user = auth.currentUser;

        if (!user) {
            alert("ログインしてください");
            return;
        }

        const rawNickname =
            document.getElementById("nickname").value;

        const rawFaculty =
            document.getElementById("faculty").value;

        const rawDepartment =
            document.getElementById("department").value;

        const gender =
            document.getElementById("gender").value;

        const grade =
            document.getElementById("grade").value;

        const rawBio =
            document.getElementById("bio").value;

        const tagsText =
            document.getElementById("tags").value;
        const tags = [...new Set(
            tagsText
                .split(/\s+/)
                .map((tag) => tag.trim())
                .filter((tag) => tag.length > 0)
        )];
        if (tags.length > 10) {
            alert("タグは10個まで入力できます");
            return;
        }
        if (tags.some((tag) => Array.from(tag).length > 10)) {
            alert("タグは1つにつき10文字以内で入力してください");
            return;
        }

        const imageFile =
            document.getElementById("profileImage").files[0];

        try {

            await refreshModerationWords();
            listenToModerationSettings();
            const nickname = maskInappropriateText(rawNickname);
            const faculty = maskInappropriateText(rawFaculty);
            const department = maskInappropriateText(rawDepartment);
            const bio = maskInappropriateText(rawBio);
            const moderatedTags = [...new Set(
                tags.map((tag) => maskInappropriateText(tag))
            )];
            const profileSnapshot =
                await getDoc(doc(db, "users", user.uid));
            let imageUrl =
                profileSnapshot.exists()
                    ? profileSnapshot.data().profileImageUrl || ""
                    : "";
            if (imageFile) {
                const compressedImage = await compressProfileImage(imageFile);
                const imageRef = ref(storage, "profiles/" + user.uid);
                await uploadBytes(imageRef, compressedImage, {
                    contentType: compressedImage.type || imageFile.type
                });
                imageUrl = await getDownloadURL(imageRef);
            }

            await updateDoc(
                doc(db, "users", user.uid),
                {
                    nickname,
                    faculty,
                    department,
                    gender,
                    grade: grade,
                    bio: bio,
                    tags: moderatedTags,
                    profileImageUrl: imageUrl
                }
            );

            registrationInProgress = false;
            alert("プロフィール保存成功");

            showModeSelect();

        } catch (error) {

            alert(error.message);

        }
    });

document
    .getElementById("requestDeleteAccountBtn")
    .addEventListener("click", async (event) => {
        const user = auth.currentUser;
        if (!user) {
            alert("ログインしてください");
            return;
        }

        if (!confirm("本当に削除申請しますか？\n\n申請後はログインできなくなります。")) {
            return;
        }

        const button = event.currentTarget;
        button.disabled = true;
        try {
            await updateDoc(doc(db, "users", user.uid), {
                deletionRequested: true,
                deletionRequestedAt: new Date()
            });
            await signOut(auth);
            alert("削除申請を受け付けました");
        } catch (error) {
            alert(error.message);
        } finally {
            button.disabled = false;
        }
    });


// ====================
// ログイン
// ====================

function getLoginErrorMessage(error) {
    const messages = {
        "auth/invalid-credential":
            "メールアドレスまたはパスワードが正しくありません。入力内容をご確認ください。",
        "auth/invalid-login-credentials":
            "メールアドレスまたはパスワードが正しくありません。入力内容をご確認ください。",
        "auth/user-not-found":
            "このメールアドレスのアカウントが見つかりません。入力内容をご確認ください。",
        "auth/wrong-password":
            "パスワードが正しくありません。もう一度ご確認ください。",
        "auth/invalid-email":
            "メールアドレスの形式をご確認ください。",
        "auth/missing-email":
            "メールアドレスを入力してください。",
        "auth/missing-password":
            "パスワードを入力してください。",
        "auth/user-disabled":
            "このアカウントは現在ご利用いただけません。",
        "auth/too-many-requests":
            "ログインに何度も失敗したため、一時的に制限されています。しばらくしてからお試しください。",
        "auth/network-request-failed":
            "通信に失敗しました。インターネット接続を確認して、もう一度お試しください。"
    };
    return messages[error?.code] ||
        "ログインできませんでした。入力内容と通信状況をご確認のうえ、もう一度お試しください。";
}

const loginNoticeAcknowledged = document.getElementById(
    "loginNoticeAcknowledged"
);
loginNoticeAcknowledged.addEventListener("change", () => {
    document.getElementById("loginBtn").disabled =
        !loginNoticeAcknowledged.checked;
});

document
    .getElementById("loginBtn")
    .addEventListener("click", async () => {

        if (!loginNoticeAcknowledged.checked) {
            alert("重要なお知らせを確認してチェックしてください");
            return;
        }

        const email =
            document.getElementById("loginEmail").value;

        const password =
            document.getElementById("loginPassword").value;

        try {

            await signInWithEmailAndPassword(
                auth,
                email,
                password
            );

        } catch (error) {

            alert(getLoginErrorMessage(error));

        }

    });


// ====================
// 認証状態
// ====================

function showLogin() {
    stopListeningToMessages();
    groupSuggestions.stopListeningToGroupSuggestions();
    document.getElementById("currentUser").textContent = "";
    document.getElementById("loginForm").classList.remove("hidden");
    document.getElementById("registerForm").classList.add("hidden");
    document.getElementById("profileForm").classList.add("hidden");
    document.getElementById("userListPage").classList.add("hidden");
    hideModePages();
    document.getElementById("matchListPage").classList.add("hidden");
    document.getElementById("groupSuggestionsPage").classList.add("hidden");
    document.getElementById("matchProfilePage").classList.add("hidden");
    document.getElementById("chatPage").classList.add("hidden");
    document.getElementById("mainNavigation").classList.add("hidden");
}

async function showProfile(user, profileData = null, showNavigation = false) {
    stopListeningToMessages();
    groupSuggestions.stopListeningToGroupSuggestions();
    if (profileData === null) {
        const profileSnapshot = await getDoc(doc(db, "users", user.uid));
        profileData = profileSnapshot.exists() ? profileSnapshot.data() : {};
    }

    document.getElementById("currentUser").textContent =
        `ログイン中: ${user.email || ""}`;
    document.getElementById("loginForm").classList.add("hidden");
    document.getElementById("registerForm").classList.add("hidden");
    document.getElementById("userListPage").classList.add("hidden");
    hideModePages();
    document.getElementById("matchListPage").classList.add("hidden");
    document.getElementById("groupSuggestionsPage").classList.add("hidden");
    document.getElementById("matchProfilePage").classList.add("hidden");
    document.getElementById("chatPage").classList.add("hidden");
    document.getElementById("profileForm").classList.remove("hidden");
    document.getElementById("nickname").value =
        maskInappropriateText(profileData.nickname) || "";
    document.getElementById("faculty").value =
        maskInappropriateText(profileData.faculty) || "";
    document.getElementById("department").value =
        maskInappropriateText(profileData.department) || "";
    document.getElementById("gender").value = profileData.gender || "";
    document.getElementById("grade").value = normalizeGrade(profileData.grade);
    document.getElementById("bio").value =
        maskInappropriateText(profileData.bio) || "";
    document.getElementById("tags").value =
        Array.isArray(profileData.tags) ? profileData.tags.join(" ") : "";
    document.getElementById("profileImage").value = "";
    document.getElementById("profileFormTitle").textContent =
        showNavigation ? "プロフィール編集" : "プロフィール登録";
    document.getElementById("mainNavigation").classList.toggle("hidden", !showNavigation);
}

function showSettingsPage() {
    const user = auth.currentUser;
    if (!user) {
        alert("ログインしてください");
        return;
    }

    stopListeningToMessages();
    groupSuggestions.stopListeningToGroupSuggestions();
    document.getElementById("loginForm").classList.add("hidden");
    document.getElementById("registerForm").classList.add("hidden");
    document.getElementById("userListPage").classList.add("hidden");
    document.getElementById("profileForm").classList.add("hidden");
    hideModePages();
    document.getElementById("matchListPage").classList.add("hidden");
    document.getElementById("groupSuggestionsPage").classList.add("hidden");
    document.getElementById("matchProfilePage").classList.add("hidden");
    document.getElementById("chatPage").classList.add("hidden");
    document.getElementById("settingsPage").classList.remove("hidden");
    document.getElementById("mainNavigation").classList.remove("hidden");
}

async function showUserList(user, mode = currentMode) {
    if (!user || !MODE_CONFIG[mode]) {
        showModeSelect();
        return;
    }

    currentMode = mode;
    const modeProfileSnapshot = await getDoc(
        doc(db, `${mode}Profiles`, user.uid)
    );
    if (auth.currentUser?.uid !== user.uid || currentMode !== mode) {
        return;
    }

    if (!modeProfileSnapshot.exists()) {
        showModeProfileForm(mode);
        return;
    }

    stopListeningToMessages();
    groupSuggestions.stopListeningToGroupSuggestions();
    document.getElementById("currentUser").textContent =
        `ログイン中: ${user.email || ""}`;
    document.getElementById("loginForm").classList.add("hidden");
    document.getElementById("registerForm").classList.add("hidden");
    document.getElementById("profileForm").classList.add("hidden");
    hideModePages();
    document.getElementById("matchListPage").classList.add("hidden");
    document.getElementById("groupSuggestionsPage").classList.add("hidden");
    document.getElementById("matchProfilePage").classList.add("hidden");
    document.getElementById("chatPage").classList.add("hidden");
    document.getElementById("userListPage").classList.remove("hidden");
    document.getElementById("mainNavigation").classList.remove("hidden");
    await loadModeUsers();
}

function showModeProfileForm(mode, profileData = {}, isEditing = false) {
    stopListeningToMessages();
    groupSuggestions.stopListeningToGroupSuggestions();
    hideModePages();
    document.getElementById("loginForm").classList.add("hidden");
    document.getElementById("registerForm").classList.add("hidden");
    document.getElementById("profileForm").classList.add("hidden");
    document.getElementById("userListPage").classList.add("hidden");
    document.getElementById("matchListPage").classList.add("hidden");
    document.getElementById("groupSuggestionsPage").classList.add("hidden");
    document.getElementById("matchProfilePage").classList.add("hidden");
    document.getElementById("chatPage").classList.add("hidden");
    const config = MODE_CONFIG[mode];
    config.fields.forEach((field) => {
        if (field.inputType === "checkboxes") {
            const selectedValues = Array.isArray(profileData[field.key])
                ? profileData[field.key]
                : [];
            document
                .querySelectorAll(`input[name="${field.inputId}"]`)
                .forEach((input) => {
                    input.checked = selectedValues.includes(input.value);
                });
        } else {
            const value = profileData[field.key] || "";
            document.getElementById(field.inputId).value =
                field.displayValues ? value : maskInappropriateText(value);
        }
    });
    document.getElementById(config.profilePageId)
        .querySelector("h2").textContent =
        `${config.title}モードプロフィール${isEditing ? "編集" : "登録"}`;
    document.getElementById(
        `save${mode[0].toUpperCase()}${mode.slice(1)}ProfileBtn`
    ).textContent = isEditing ? "更新" : "保存";
    document.getElementById(config.profilePageId).classList.remove("hidden");
    document.getElementById("mainNavigation").classList.remove("hidden");
}

async function editCurrentModeProfile() {
    const currentUser = auth.currentUser;
    const mode = currentMode;
    if (!currentUser || !MODE_CONFIG[mode]) {
        alert("編集するモードプロフィールがありません");
        return;
    }

    try {
        const profileSnapshot = await getDoc(
            doc(db, `${mode}Profiles`, currentUser.uid)
        );
        if (
            auth.currentUser?.uid !== currentUser.uid ||
            currentMode !== mode
        ) {
            return;
        }
        showModeProfileForm(
            mode,
            profileSnapshot.exists() ? profileSnapshot.data() : {},
            profileSnapshot.exists()
        );
    } catch (error) {
        alert(error.message);
    }
}

function showModeSelect() {
    stopListeningToMessages();
    groupSuggestions.stopListeningToGroupSuggestions();
    currentMode = null;
    document.getElementById("loginForm").classList.add("hidden");
    document.getElementById("registerForm").classList.add("hidden");
    document.getElementById("userListPage").classList.add("hidden");
    document.getElementById("profileForm").classList.add("hidden");
    hideModePages();
    document.getElementById("matchListPage").classList.add("hidden");
    document.getElementById("groupSuggestionsPage").classList.add("hidden");
    document.getElementById("matchProfilePage").classList.add("hidden");
    document.getElementById("chatPage").classList.add("hidden");
    document.getElementById("modeSelectPage").classList.remove("hidden");
    document.getElementById("mainNavigation").classList.remove("hidden");
}

async function openMode(mode) {
    const user = auth.currentUser;
    if (!user) {
        alert("ログインしてください");
        return;
    }

    try {
        if (!MODE_CONFIG[mode]) {
            throw new Error("選択したモードは利用できません");
        }

        currentMode = mode;
        await showUserList(user, mode);
    } catch (error) {
        alert(error.message);
    }
}

document
    .getElementById("relationshipModeBtn")
    .addEventListener("click", () => openMode("relationship"));

document
    .getElementById("studyModeBtn")
    .addEventListener("click", () => openMode("study"));

document
    .getElementById("hobbyModeBtn")
    .addEventListener("click", () => openMode("hobby"));

document
    .getElementById("careerModeBtn")
    .addEventListener("click", () => openMode("career"));

document
    .getElementById("exchangeModeBtn")
    .addEventListener("click", () => openMode("exchange"));

Object.entries(MODE_CONFIG).forEach(([mode, config]) => {
    document
        .getElementById(`save${mode[0].toUpperCase()}${mode.slice(1)}ProfileBtn`)
        .addEventListener("click", async () => {
            const user = auth.currentUser;
            if (!user) {
                alert("ログインしてください");
                return;
            }

            try {
                await refreshModerationWords();
                const profile = {};
                for (const field of config.fields) {
                    let value = field.inputType === "checkboxes"
                        ? [...document.querySelectorAll(
                            `input[name="${field.inputId}"]:checked`
                        )].map((input) => input.value)
                        : document.getElementById(field.inputId).value.trim();
                    if (!field.displayValues &&
                        field.inputType !== "checkboxes") {
                        value = maskInappropriateText(value);
                    }
                    if (value.length === 0) {
                        alert(`${config.title}プロフィールの項目をすべて入力してください`);
                        return;
                    }
                    profile[field.key] = value;
                }

                await setDoc(
                    doc(db, `${mode}Profiles`, user.uid),
                    profile,
                    { merge: true }
                );
                alert("保存完了");
                await showUserList(user, mode);
            } catch (error) {
                alert(error.message);
            }
        });
});

onAuthStateChanged(auth, async (user) => {
    if (!user) {
        unsubscribeModerationSettings?.();
        unsubscribeModerationSettings = null;
        setModerationWords([]);
        registrationInProgress = false;
        groupSuggestions.scheduleGroupSuggestionRefresh(null);
        showLogin();
        return;
    }

    if (registrationInProgress) {
        return;
    }

    try {
        const userSnapshot = await getDoc(doc(db, "users", user.uid));
        if (auth.currentUser?.uid !== user.uid) {
            return;
        }

        if (!userSnapshot.exists()) {
            alert("ユーザー情報が見つからないため、ログアウトします。");
            await signOut(auth);
            return;
        }

        const profile = userSnapshot.data();
        if (profile?.deletionRequested) {
            alert("このアカウントは削除申請中です。");
            await signOut(auth);
            return;
        }

        const suspensionExpiry = profile?.suspendedUntil?.toDate
            ? profile.suspendedUntil.toDate()
            : profile?.suspendedUntil
                ? new Date(profile.suspendedUntil)
                : null;
        const suspensionActive = profile?.suspended === true &&
            (!profile.suspendedUntil ||
                !Number.isFinite(suspensionExpiry?.getTime()) ||
                suspensionExpiry.getTime() > Date.now());
        if (suspensionActive) {
            window.location.href = "./suspended.html";
            return;
        }
        await refreshModerationWords();
        if (auth.currentUser?.uid !== user.uid) {
            return;
        }
        listenToModerationSettings();
        if (userSnapshot.exists()) {
            try {
                await updateDoc(doc(db, "users", user.uid), {
                    lastLoginAt: new Date()
                });
            } catch (error) {
                alert(`最終ログイン日時を保存できませんでした: ${error.message}`);
            }
            if (auth.currentUser?.uid !== user.uid) {
                return;
            }
        }
        groupSuggestions.scheduleGroupSuggestionRefresh(user.uid);

        if (
            !profile?.nickname ||
            !profile.faculty ||
            !profile.department ||
            !profile.grade
        ) {
            await showProfile(user, profile);
            return;
        }

        showModeSelect();
    } catch (error) {
        alert(error.message);
    }
});

document
    .getElementById("logoutBtn")
    .addEventListener("click", async () => {
        try {
            await signOut(auth);
        } catch (error) {
            alert(error.message);
        }
    });

document
    .getElementById("homeNavBtn")
    .addEventListener("click", showModeSelect);

document
    .getElementById("matchesNavBtn")
    .addEventListener("click", showMatchList);

document
    .getElementById("groupsNavBtn")
    .addEventListener("click", groupSuggestions.showGroupSuggestions);

document
    .getElementById("settingsNavBtn")
    .addEventListener("click", showSettingsPage);

document
    .getElementById("settingsProfileBtn")
    .addEventListener("click", async () => {
        const user = auth.currentUser;
        if (user) {
            try {
                await showProfile(user, null, true);
            } catch (error) {
                alert(error.message);
            }
        }
    });

// ====================
// ユーザー一覧
// ====================

function calculateExchangeMatch(myProfile, targetProfile) {
    const mySpeakLanguages = new Set(
        Array.isArray(myProfile.speakLanguages) ? myProfile.speakLanguages : []
    );
    const myLearnLanguages = new Set(
        Array.isArray(myProfile.learnLanguages) ? myProfile.learnLanguages : []
    );
    const targetSpeakLanguages = new Set(
        Array.isArray(targetProfile.speakLanguages)
            ? targetProfile.speakLanguages
            : []
    );
    const targetLearnLanguages = new Set(
        Array.isArray(targetProfile.learnLanguages)
            ? targetProfile.learnLanguages
            : []
    );
    const commonPoints = [];

    myLearnLanguages.forEach((language) => {
        if (targetSpeakLanguages.has(language)) {
            commonPoints.push({
                learner: "あなた",
                speaker: "相手",
                language
            });
        }
    });
    targetLearnLanguages.forEach((language) => {
        if (mySpeakLanguages.has(language)) {
            commonPoints.push({
                learner: "相手",
                speaker: "あなた",
                language
            });
        }
    });

    return {
        matchCount: commonPoints.length,
        score: commonPoints.length * 50,
        commonPoints
    };
}

async function loadModeUsers() {

    const currentUser = auth.currentUser;
    const mode = currentMode;

    if (!currentUser || !MODE_CONFIG[mode]) {
        showModeSelect();
        return;
    }

    try {
        const [
            modeProfiles,
            passes,
            likedUsers,
            blockedUsers,
            usersBlockingCurrentUser
        ] = await Promise.all([
            getDocs(collection(db, `${mode}Profiles`)),
            getDocs(query(
                collection(db, "passes"),
                where("fromUserId", "==", currentUser.uid),
                where("mode", "==", mode)
            )),
            getDocs(query(
                collection(db, "likes"),
                where("fromUserId", "==", currentUser.uid),
                where("mode", "==", mode)
            )),
            getDocs(query(
                collection(db, "blocks"),
                where("fromUserId", "==", currentUser.uid)
            )),
            getDocs(query(
                collection(db, "blocks"),
                where("toUserId", "==", currentUser.uid)
            ))
        ]);

        if (
            auth.currentUser?.uid !== currentUser.uid ||
            currentMode !== mode
        ) {
            return;
        }

        if (!modeProfiles.docs.some((profileDoc) => profileDoc.id === currentUser.uid)) {
            await showUserList(currentUser, mode);
            return;
        }
        const currentModeProfile = modeProfiles.docs
            .find((profileDoc) => profileDoc.id === currentUser.uid)
            .data();
        const oppositeExchangeType = mode === "exchange"
            ? {
                japanese: "international",
                international: "japanese"
            }[currentModeProfile.exchangeType]
            : null;

        const cutoff = new Date();
        cutoff.setDate(cutoff.getDate() - 30);
        const passedUserIds = new Set();
        const likedUserIds = new Set();
        const blockedUserIds = new Set(
            [
                ...blockedUsers.docs.map((blockDoc) => blockDoc.data().toUserId),
                ...usersBlockingCurrentUser.docs.map(
                    (blockDoc) => blockDoc.data().fromUserId
                )
            ]
        );
        passes.forEach((passDoc) => {
            const pass = passDoc.data();
            const createdAt = pass.createdAt?.toDate
                ? pass.createdAt.toDate()
                : new Date(pass.createdAt);
            if (
                pass.toUserId &&
                Number.isFinite(createdAt.getTime()) &&
                createdAt > cutoff
            ) {
                passedUserIds.add(pass.toUserId);
            }
        });
        likedUsers.forEach((likeDoc) => {
            const like = likeDoc.data();
            if (like.toUserId) {
                likedUserIds.add(like.toUserId);
            }
        });

        currentIndex = 0;
        const candidateProfiles = await Promise.all(
            modeProfiles.docs
                .filter((profileDoc) =>
                    profileDoc.id !== currentUser.uid &&
                    !blockedUserIds.has(profileDoc.id) &&
                    !passedUserIds.has(profileDoc.id) &&
                    !likedUserIds.has(profileDoc.id) &&
                    (
                        mode !== "exchange" ||
                        (
                            oppositeExchangeType &&
                            profileDoc.data().exchangeType === oppositeExchangeType
                        )
                    )
                )
                .map(async (profileDoc) => {
                    const userSnapshot = await getDoc(
                        doc(db, "users", profileDoc.id)
                    );
                    if (!userSnapshot.exists()) {
                        return null;
                    }
                    const profile = {
                        id: userSnapshot.id,
                        ...maskUserProfile(userSnapshot.data())
                    };
                    if (profile.deletionRequested) {
                        return null;
                    }
                    if (
                        mode === "relationship" &&
                        currentModeProfile.targetGender &&
                        !["all", "both"].includes(
                            currentModeProfile.targetGender
                        )
                    ) {
                        const targetGender = currentModeProfile.targetGender;
                        const genderMatches = targetGender === "other"
                            ? ["other", "no_answer"].includes(profile.gender)
                            : profile.gender === targetGender;
                        if (!genderMatches) {
                            return null;
                        }
                    }
                    if (mode === "exchange") {
                        const exchangeProfile = profileDoc.data();
                        const compatibility = calculateExchangeMatch(
                            currentModeProfile,
                            exchangeProfile
                        );
                        profile.exchangeProfile = exchangeProfile;
                        profile.exchangeMatchCount = compatibility.matchCount;
                        profile.exchangeMatchScore = compatibility.score;
                        profile.exchangeCommonPoints = compatibility.commonPoints;
                    }
                    return profile;
                })
        );

        if (
            auth.currentUser?.uid !== currentUser.uid ||
            currentMode !== mode
        ) {
            return;
        }

        users = candidateProfiles.filter((profile) => profile !== null);
        if (mode === "exchange") {
            users.sort((first, second) =>
                second.exchangeMatchCount - first.exchangeMatchCount
            );
        }

        showCurrentUser();

    } catch (error) {

        alert(error.message);

    }
}

function getMatchUnreadCount(match, userId) {
    const unreadCount = match.user1 === userId
        ? match.user1Unread
        : match.user2Unread;
    return Math.max(0, Number(unreadCount) || 0);
}

function isNewMatchForUser(match, userId) {
    return match.user1 === userId
        ? match.user1SeenMatch !== true
        : match.user2SeenMatch !== true;
}

function getMatchActivityTime(match) {
    const value = match.lastMessageAt || match.createdAt;
    if (value?.toDate) {
        return value.toDate().getTime();
    }
    if (value instanceof Date) {
        return value.getTime();
    }
    const timestamp = new Date(value || 0).getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
}

function sortMatchesByPriority(userId) {
    matchesWithProfiles.sort((first, second) => {
        const unreadDifference =
            getMatchUnreadCount(second.match, userId) -
            getMatchUnreadCount(first.match, userId);
        if (unreadDifference !== 0) {
            return unreadDifference;
        }

        const newDifference =
            Number(isNewMatchForUser(second.match, userId)) -
            Number(isNewMatchForUser(first.match, userId));
        if (newDifference !== 0) {
            return newDifference;
        }

        return getMatchActivityTime(second.match) -
            getMatchActivityTime(first.match);
    });
}

function setMatchSeenLocally(matchId, userId) {
    const entry = matchesWithProfiles.find(
        ({ match }) => match.id === matchId
    );
    if (!entry) {
        return;
    }
    if (entry.match.user1 === userId) {
        entry.match.user1SeenMatch = true;
    } else if (entry.match.user2 === userId) {
        entry.match.user2SeenMatch = true;
    }
    sortMatchesByPriority(userId);
}

async function markMatchSeen(match, userId) {
    const seenField = match.user1 === userId
        ? "user1SeenMatch"
        : match.user2 === userId
            ? "user2SeenMatch"
            : null;
    if (!seenField) {
        throw new Error("このマッチを確認できません");
    }
    if (match[seenField] === true) {
        return;
    }

    await updateDoc(doc(db, "matches", match.id), {
        [seenField]: true
    });
    match[seenField] = true;
    setMatchSeenLocally(match.id, userId);
    if (!document.getElementById("matchListPage").classList.contains("hidden")) {
        renderMatchPage();
    }
}

async function showMatchList() {
    const currentUser = auth.currentUser;
    if (!currentUser) {
        alert("ログインしてください");
        return;
    }

    stopListeningToMessages();
    groupSuggestions.stopListeningToGroupSuggestions();
    document.getElementById("userListPage").classList.add("hidden");
    document.getElementById("profileForm").classList.add("hidden");
    hideModePages();
    document.getElementById("groupSuggestionsPage").classList.add("hidden");
    document.getElementById("matchProfilePage").classList.add("hidden");
    document.getElementById("chatPage").classList.add("hidden");
    document.getElementById("matchListPage").classList.remove("hidden");
    document.getElementById("groupSuggestionsPage").classList.add("hidden");
    document.getElementById("mainNavigation").classList.remove("hidden");

    const matchList = document.getElementById("matchList");
    matchList.textContent = "読み込み中...";
    document.getElementById("matchPagination").replaceChildren();

    try {
        const [
            user1Matches,
            user2Matches,
            blockedByCurrentUser,
            blockingCurrentUser
        ] = await Promise.all([
            getDocs(query(
                collection(db, "matches"),
                where("user1", "==", currentUser.uid)
            )),
            getDocs(query(
                collection(db, "matches"),
                where("user2", "==", currentUser.uid)
            )),
            getDocs(query(
                collection(db, "blocks"),
                where("fromUserId", "==", currentUser.uid)
            )),
            getDocs(query(
                collection(db, "blocks"),
                where("toUserId", "==", currentUser.uid)
            ))
        ]);

        if (auth.currentUser?.uid !== currentUser.uid) {
            return;
        }

        const matchesById = new Map();
        [...user1Matches.docs, ...user2Matches.docs].forEach((matchDoc) => {
            matchesById.set(matchDoc.id, {
                id: matchDoc.id,
                ...matchDoc.data()
            });
        });

        const blockedPartnerIds = new Set([
            ...blockedByCurrentUser.docs.map((blockDoc) => blockDoc.data().toUserId),
            ...blockingCurrentUser.docs.map((blockDoc) => blockDoc.data().fromUserId)
        ]);
        const matchesByPartner = new Map();
        matchesById.forEach((match) => {
            const partnerId =
                match.user1 === currentUser.uid ? match.user2 : match.user1;
            if (partnerId && !blockedPartnerIds.has(partnerId)) {
                const existing = matchesByPartner.get(partnerId);
                const modes = new Set([
                    ...(Array.isArray(existing?.match.modes)
                        ? existing.match.modes
                        : []),
                    ...(Array.isArray(match.modes) ? match.modes : [])
                ]);
                matchesByPartner.set(partnerId, {
                    match: {
                        ...(existing?.match || match),
                        modes: [...modes]
                    },
                    partnerId
                });
            }
        });

        matchesWithProfiles = await Promise.all(
            [...matchesByPartner.values()].map(async ({ match, partnerId }) => {
                const profileSnapshot = await getDoc(doc(db, "users", partnerId));
                const profile = profileSnapshot.exists()
                    ? profileSnapshot.data()
                    : null;
                if (!profile || profile.deletionRequested) {
                    return null;
                }
                return {
                    match,
                    partnerId,
                    profile: maskUserProfile(profile)
                };
            })
        );
        matchesWithProfiles = matchesWithProfiles.filter(
            (profile) => profile !== null
        );
        sortMatchesByPriority(currentUser.uid);

        if (auth.currentUser?.uid !== currentUser.uid) {
            return;
        }

        matchList.replaceChildren();
        document.getElementById("matchPagination").replaceChildren();
        if (matchesWithProfiles.length === 0) {
            matchList.textContent = "マッチはまだありません";
            return;
        }

        currentMatchPage = 0;
        renderMatchPage();
    } catch (error) {
        matchList.textContent = "";
        alert(error.message);
    }
}

function renderMatchPage() {
    const currentUser = auth.currentUser;
    if (!currentUser) {
        return;
    }

    const matchList = document.getElementById("matchList");
    const pageCount = Math.ceil(matchesWithProfiles.length / MATCHES_PER_PAGE);
    const startIndex = currentMatchPage * MATCHES_PER_PAGE;
    const currentPageMatches = matchesWithProfiles.slice(
        startIndex,
        startIndex + MATCHES_PER_PAGE
    );
    matchList.replaceChildren();

    currentPageMatches.forEach(({ match, partnerId, profile }) => {
        const card = document.createElement("div");
        card.className = "matchCard";

        const image = document.createElement("img");
        image.alt = "プロフィール画像";
        if (profile.profileImageUrl) {
            image.src = profile.profileImageUrl;
        } else {
            image.classList.add("hidden");
        }

        const info = document.createElement("div");
        info.className = "matchCardInfo";
        const modeLabel = document.createElement("div");
        modeLabel.textContent = (match.modes || [])
            .map((mode) => MODE_CONFIG[mode]?.icon || "")
            .join("");
        const name = document.createElement("strong");
        name.textContent = profile.nickname || "名前未設定";
        info.append(modeLabel, name);

        const unreadCount = Number(
            match.user1 === currentUser.uid
                ? match.user1Unread
                : match.user2Unread
        ) || 0;
        if (unreadCount > 0) {
            const badge = document.createElement("span");
            badge.className = "unreadBadge";
            badge.textContent = `🔴 ${unreadCount}件`;
            info.append(badge);
        }

        if (isNewMatchForUser(match, currentUser.uid)) {
            const newLabel = document.createElement("span");
            newLabel.className = "newMatchBadge";
            newLabel.textContent = "NEW";
            info.append(newLabel);
        }

        const profileButton = document.createElement("button");
        profileButton.type = "button";
        profileButton.textContent = "プロフィール";
        profileButton.addEventListener("click", () => {
            showMatchProfile(match, partnerId, profile);
        });

        const chatButton = document.createElement("button");
        chatButton.type = "button";
        chatButton.textContent = "チャット";
        chatButton.addEventListener("click", () => {
            openChat(match, partnerId, profile.nickname || "チャット");
        });

        const actions = document.createElement("div");
        actions.className = "matchCardActions";
        actions.append(profileButton, chatButton);
        card.append(image, info, actions);
        matchList.append(card);
    });

    const pagination = document.getElementById("matchPagination");
    pagination.replaceChildren();
    if (pageCount <= 1) {
        return;
    }

    const previousButton = document.createElement("button");
    previousButton.type = "button";
    previousButton.textContent = "前へ";
    previousButton.disabled = currentMatchPage === 0;
    previousButton.addEventListener("click", () => {
        currentMatchPage--;
        renderMatchPage();
    });

    const pageLabel = document.createElement("span");
    pageLabel.textContent =
        `${currentMatchPage + 1} / ${pageCount}ページ`;

    const nextButton = document.createElement("button");
    nextButton.type = "button";
    nextButton.textContent = "次へ";
    nextButton.disabled = currentMatchPage >= pageCount - 1;
    nextButton.addEventListener("click", () => {
        currentMatchPage++;
        renderMatchPage();
    });
    pagination.append(previousButton, pageLabel, nextButton);
}

async function loadBlockedUsers() {
    const currentUser = auth.currentUser;
    const blockedUsersList = document.getElementById("blockedUsersList");
    blockedUsersList.textContent = "読み込み中...";
    if (!currentUser) {
        blockedUsersList.textContent = "ログインしてください";
        return;
    }

    try {
        const blockedUsersSnapshot = await getDocs(query(
            collection(db, "blocks"),
            where("fromUserId", "==", currentUser.uid)
        ));
        const blocksByUser = new Map();
        blockedUsersSnapshot.docs.forEach((blockDoc) => {
            const targetUserId = blockDoc.data().toUserId;
            if (!targetUserId) {
                return;
            }
            const existing = blocksByUser.get(targetUserId) || [];
            existing.push(blockDoc.id);
            blocksByUser.set(targetUserId, existing);
        });

        const profiles = await Promise.all(
            [...blocksByUser.entries()].map(async ([userId, blockIds]) => {
                const profileSnapshot = await getDoc(doc(db, "users", userId));
                return {
                    userId,
                    blockIds,
                    nickname: profileSnapshot.exists()
                        ? maskInappropriateText(
                            profileSnapshot.data().nickname
                        ) || "名前未設定"
                        : "退会済みユーザー"
                };
            })
        );
        if (auth.currentUser?.uid !== currentUser.uid) {
            return;
        }

        blockedUsersList.replaceChildren();
        if (profiles.length === 0) {
            blockedUsersList.textContent = "ブロックしたユーザーはいません";
            return;
        }

        profiles.forEach(({ userId, blockIds, nickname }) => {
            const item = document.createElement("div");
            item.className = "blockedUserItem";
            const name = document.createElement("span");
            name.textContent = nickname;
            const unblockButton = document.createElement("button");
            unblockButton.type = "button";
            unblockButton.textContent = "ブロック解除";
            unblockButton.addEventListener("click", async () => {
                unblockButton.disabled = true;
                try {
                    await Promise.all([
                        ...blockIds.map((blockId) =>
                            deleteDoc(doc(db, "blocks", blockId))
                        ),
                        deleteDoc(doc(
                            db,
                            "blocks",
                            getBlockDocumentId(currentUser.uid, userId)
                        ))
                    ]);
                    await Promise.all([loadBlockedUsers(), showMatchList()]);
                } catch (error) {
                    alert(error.message);
                    unblockButton.disabled = false;
                }
            });
            item.append(name, unblockButton);
            blockedUsersList.append(item);
        });
    } catch (error) {
        blockedUsersList.textContent = "";
        alert(error.message);
    }
}

document
    .getElementById("toggleBlockedUsersBtn")
    .addEventListener("click", async () => {
        const section = document.getElementById("blockedUsersSection");
        const isHidden = section.classList.toggle("hidden");
        if (!isHidden) {
            await loadBlockedUsers();
        }
    });

function renderMatchedModeProfiles(modeProfiles) {
    const container = document.getElementById("matchModeProfiles");
    container.replaceChildren();

    if (modeProfiles.length === 0) {
        container.textContent = "マッチしたモードのプロフィール情報はありません";
        return;
    }

    modeProfiles.forEach(({ mode, profile }) => {
        const config = MODE_CONFIG[mode];
        const section = document.createElement("section");
        section.className = "matchModeProfile";
        const heading = document.createElement("h3");
        heading.textContent = `${config.icon} ${config.title}プロフィール`;
        section.append(heading);

        if (!profile) {
            const unavailable = document.createElement("p");
            unavailable.textContent = "プロフィールを取得できません";
            section.append(unavailable);
            container.append(section);
            return;
        }

        const safeProfile = maskModeProfile(profile, mode);
        const fields = document.createElement("dl");
        fields.className = "matchModeProfileFields";
        config.fields.forEach((field) => {
            const rawValue = safeProfile[field.key];
            const values = Array.isArray(rawValue) ? rawValue : [rawValue];
            const displayValues = values
                .filter((value) =>
                    (typeof value === "string" || typeof value === "number") &&
                    String(value).trim()
                )
                .map((value) => {
                    const text = String(value).trim();
                    return field.displayValues?.[text] ||
                        (field.inputType === "checkboxes"
                            ? text
                            : maskInappropriateText(text));
                });

            const label = document.createElement("dt");
            label.textContent = field.label;
            const value = document.createElement("dd");
            value.textContent = displayValues.length > 0
                ? displayValues.join("、")
                : "未設定";
            fields.append(label, value);
        });
        section.append(fields);
        container.append(section);
    });
}

function renderProfileDetails(profile) {
    profile = maskUserProfile(profile || {});
    const image = document.getElementById("matchProfileImage");
    if (profile.profileImageUrl) {
        image.src = profile.profileImageUrl;
        image.classList.remove("hidden");
    } else {
        image.removeAttribute("src");
        image.classList.add("hidden");
    }

    document.getElementById("matchProfileNickname").textContent =
        profile.nickname || "名前未設定";
    document.getElementById("matchProfileFaculty").textContent =
        profile.faculty || "";
    document.getElementById("matchProfileDepartment").textContent =
        profile.department || "";
    document.getElementById("matchProfileGender").textContent =
        GENDER_LABELS[profile.gender]
            ? `性別: ${GENDER_LABELS[profile.gender]}`
            : "";
    document.getElementById("matchProfileGrade").textContent =
        normalizeGrade(profile.grade);
    document.getElementById("matchProfileTags").textContent =
        formatTags(profile.tags);
    document.getElementById("matchProfileBio").textContent =
        profile.bio || "";
    document.getElementById("matchModeProfiles").textContent =
        "モードプロフィール情報はありません";
}

async function showGroupMemberProfile(userId) {
    const currentUser = auth.currentUser;
    if (
        !currentUser ||
        !groupSuggestions.isCurrentGroupMember(userId)
    ) {
        return;
    }

    const loadId = ++matchProfileLoadId;
    groupSuggestions.stopListeningToGroupSuggestions();
    matchProfileBackPage = "groupSuggestionsPage";
    document.getElementById("groupSuggestionsPage").classList.add("hidden");
    document.getElementById("matchListPage").classList.add("hidden");
    document.getElementById("chatPage").classList.add("hidden");
    document.getElementById("matchProfilePage").classList.remove("hidden");
    renderProfileDetails({});
    document.getElementById("matchProfileNickname").textContent =
        "プロフィールを読み込み中...";

    try {
        const [profileSnapshot, isBlocked] = await Promise.all([
            getDoc(doc(db, "users", userId)),
            isBlockedBetweenUsers(currentUser.uid, userId)
        ]);
        if (
            loadId !== matchProfileLoadId ||
            auth.currentUser?.uid !== currentUser.uid ||
            document.getElementById("matchProfilePage").classList.contains("hidden")
        ) {
            return;
        }
        if (isBlocked || !groupSuggestions.isCurrentGroupMember(userId)) {
            document.getElementById("matchProfileNickname").textContent =
                "プロフィールを表示できません";
            return;
        }
        if (!profileSnapshot.exists()) {
            document.getElementById("matchProfileNickname").textContent =
                "プロフィールが見つかりません";
            return;
        }
        renderProfileDetails(profileSnapshot.data());
    } catch (error) {
        if (loadId === matchProfileLoadId) {
            document.getElementById("matchProfileNickname").textContent =
                "プロフィールを読み込めませんでした";
            alert(error.message);
        }
    }
}

async function showMatchProfile(match, partnerId, profile) {
    const currentUser = auth.currentUser;
    const isMatchParticipant = currentUser && match && (
        (match.user1 === currentUser.uid && match.user2 === partnerId) ||
        (match.user2 === currentUser.uid && match.user1 === partnerId)
    );
    if (!isMatchParticipant) {
        alert("マッチ情報を確認できません");
        return;
    }

    try {
        await markMatchSeen(match, currentUser.uid);
    } catch (error) {
        alert(`NEW状態を更新できませんでした: ${error.message}`);
    }

    const loadId = ++matchProfileLoadId;
    const matchedModes = [...new Set([
        ...(Array.isArray(match.modes) ? match.modes : []),
        ...(typeof match.mode === "string" ? [match.mode] : [])
    ])].filter((mode) =>
        typeof mode === "string" &&
        Object.prototype.hasOwnProperty.call(MODE_CONFIG, mode)
    );

    stopListeningToMessages();
    groupSuggestions.stopListeningToGroupSuggestions();
    matchProfileBackPage = "matchListPage";
    hideModePages();
    document.getElementById("matchListPage").classList.add("hidden");
    document.getElementById("groupSuggestionsPage").classList.add("hidden");
    document.getElementById("chatPage").classList.add("hidden");
    document.getElementById("matchProfilePage").classList.remove("hidden");

    renderProfileDetails(profile);
    const modeProfilesContainer = document.getElementById("matchModeProfiles");
    modeProfilesContainer.textContent = matchedModes.length > 0
        ? "読み込み中..."
        : "マッチしたモードのプロフィール情報はありません";

    if (matchedModes.length === 0) {
        return;
    }

    try {
        const modeProfiles = await Promise.all(
            matchedModes.map(async (mode) => {
                const snapshot = await getDoc(
                    doc(db, `${mode}Profiles`, partnerId)
                );
                return {
                    mode,
                    profile: snapshot.exists() ? snapshot.data() : null
                };
            })
        );

        if (
            loadId !== matchProfileLoadId ||
            auth.currentUser?.uid !== currentUser.uid ||
            document.getElementById("matchProfilePage").classList.contains("hidden")
        ) {
            return;
        }
        renderMatchedModeProfiles(modeProfiles);
    } catch (error) {
        if (loadId === matchProfileLoadId) {
            modeProfilesContainer.textContent = "プロフィールの読み込みに失敗しました";
            alert(error.message);
        }
    }
}

document
    .getElementById("backToMatchListBtn")
    .addEventListener("click", () => {
        matchProfileLoadId++;
        document.getElementById("matchProfilePage").classList.add("hidden");
        document.getElementById(matchProfileBackPage).classList.remove("hidden");
        if (matchProfileBackPage === "groupSuggestionsPage") {
            const currentUser = auth.currentUser;
            if (currentUser) {
                groupSuggestions.listenToSharedGroupSuggestions(currentUser.uid);
            }
        }
    });

async function openChat(match, partnerId, partnerName) {
    const currentUser = auth.currentUser;
    if (!currentUser) {
        alert("ログインしてください");
        return;
    }

    stopListeningToMessages();
    groupSuggestions.stopListeningToGroupSuggestions();
    try {
        if (await isBlockedBetweenUsers(currentUser.uid, partnerId)) {
            alert("ブロック中のユーザーとはチャットできません");
            await showMatchList();
            return;
        }
    } catch (error) {
        alert(error.message);
        return;
    }
    if (auth.currentUser?.uid !== currentUser.uid) {
        return;
    }

    activeMatch = { id: match.id, partnerId, partnerName };
    hideModePages();
    document.getElementById("matchListPage").classList.add("hidden");
    document.getElementById("matchProfilePage").classList.add("hidden");
    document.getElementById("userListPage").classList.add("hidden");
    document.getElementById("profileForm").classList.add("hidden");
    document.getElementById("groupSuggestionsPage").classList.add("hidden");
    document.getElementById("chatPage").classList.remove("hidden");
    document.getElementById("chatPartnerName").textContent = partnerName;
    document.getElementById("messageRemain").textContent =
        `残り送信回数 ${MAX_MESSAGES_PER_USER}/${MAX_MESSAGES_PER_USER}`;
    document.getElementById("messageRemain").dataset.remaining =
        String(MAX_MESSAGES_PER_USER);
    document.getElementById("messageLimitNotice").classList.add("hidden");
    document.getElementById("lastMessageWarning").classList.add("hidden");
    document.getElementById("chatBlockedNotice").classList.add("hidden");
    document.getElementById("messageInput").disabled = false;
    document.getElementById("sendMessageBtn").disabled = false;
    document.getElementById("blockUserBtn").disabled = false;
    document.getElementById("chatMessages").textContent = "読み込み中...";

    const matchRef = doc(db, "matches", match.id);
    try {
        await runTransaction(db, async (transaction) => {
            const ownBlockRef = doc(
                db,
                "blocks",
                getBlockDocumentId(currentUser.uid, partnerId)
            );
            const partnerBlockRef = doc(
                db,
                "blocks",
                getBlockDocumentId(partnerId, currentUser.uid)
            );
            const [matchSnapshot, ownBlockSnapshot, partnerBlockSnapshot] =
                await Promise.all([
                    transaction.get(matchRef),
                    transaction.get(ownBlockRef),
                    transaction.get(partnerBlockRef)
                ]);
            if (ownBlockSnapshot.exists() || partnerBlockSnapshot.exists()) {
                throw new Error("ブロック中のユーザーとはチャットできません");
            }
            if (!matchSnapshot.exists()) {
                throw new Error("マッチ情報が見つかりません");
            }

            const matchData = matchSnapshot.data();
            if (
                matchData.user1 !== currentUser.uid &&
                matchData.user2 !== currentUser.uid
            ) {
                throw new Error("このマッチにアクセスできません");
            }
            const unreadField = matchData.user1 === currentUser.uid
                ? "user1Unread"
                : "user2Unread";
            const seenField = matchData.user1 === currentUser.uid
                ? "user1SeenMatch"
                : "user2SeenMatch";
            const updates = { [unreadField]: 0 };
            [
                "user1Unread",
                "user2Unread",
                "user1MessageCount",
                "user2MessageCount"
            ].forEach((field) => {
                if (typeof matchData[field] !== "number") {
                    updates[field] = 0;
                }
            });
            updates[seenField] = true;
            transaction.update(matchRef, updates);
        });
        setMatchSeenLocally(match.id, currentUser.uid);
    } catch (error) {
        alert(error.message);
        stopListeningToMessages();
        await showMatchList();
        return;
    }

    if (
        auth.currentUser?.uid !== currentUser.uid ||
        activeMatch?.id !== match.id
    ) {
        return;
    }

    unsubscribeActiveMatch = onSnapshot(
        matchRef,
        (snapshot) => {
            if (snapshot.exists() && activeMatch?.id === match.id) {
                updateMessageLimitView(snapshot.data(), currentUser.uid);
            }
        },
        (error) => {
            alert(error.message);
        }
    );

    const messagesQuery = query(
        collection(db, "matches", match.id, "messages"),
        orderBy("createdAt", "asc")
    );
    const blockQueries = [
        query(
            collection(db, "blocks"),
            where("fromUserId", "==", currentUser.uid),
            where("toUserId", "==", partnerId)
        ),
        query(
            collection(db, "blocks"),
            where("fromUserId", "==", partnerId),
            where("toUserId", "==", currentUser.uid)
        )
    ];
    const blockStates = [false, false];
    unsubscribeBlockStatus = blockQueries.map((blockQuery, index) =>
        onSnapshot(
            blockQuery,
            (snapshot) => {
                blockStates[index] = !snapshot.empty;
                setChatBlocked(blockStates.some(Boolean));
            },
            (error) => alert(error.message)
        )
    );
    unsubscribeMessages = onSnapshot(
        messagesQuery,
        (snapshot) => {
            renderMessages(snapshot.docs);
        },
        (error) => {
            alert(error.message);
        }
    );
}

function setChatBlocked(blocked) {
    const isBlocked = chatBlocked || blocked;
    chatBlocked = isBlocked;
    document.getElementById("chatBlockedNotice").classList.toggle(
        "hidden",
        !isBlocked
    );
    document.getElementById("messageInput").disabled = isBlocked;
    document.getElementById("sendMessageBtn").disabled = isBlocked ||
        Number(document.getElementById("messageRemain").dataset.remaining) <= 0;
    document.getElementById("blockUserBtn").disabled = isBlocked;
    if (isBlocked && unsubscribeMessages) {
        unsubscribeMessages();
        unsubscribeMessages = null;
        document.getElementById("chatMessages").textContent =
            "ブロックされたため、このチャットは利用できません";
    }
}

function updateMessageLimitView(matchData, userId) {
    const countField = matchData.user1 === userId
        ? "user1MessageCount"
        : "user2MessageCount";
    const count = Math.max(0, Number(matchData[countField]) || 0);
    const remaining = Math.max(0, MAX_MESSAGES_PER_USER - count);
    const limitView = document.getElementById("messageRemain");
    limitView.textContent =
        `残り送信回数 ${remaining}/${MAX_MESSAGES_PER_USER}`;
    limitView.dataset.remaining = String(remaining);
    document.getElementById("messageLimitNotice").classList.toggle(
        "hidden",
        remaining > 0
    );
    document.getElementById("lastMessageWarning").classList.toggle(
        "hidden",
        remaining !== 1
    );
    document.getElementById("sendMessageBtn").disabled =
        chatBlocked || remaining === 0;
}

function renderMessages(messageDocs) {
    const currentUser = auth.currentUser;
    const messages = document.getElementById("chatMessages");
    messages.replaceChildren();

    if (messageDocs.length === 0) {
        messages.textContent = "メッセージはまだありません";
        return;
    }

    messageDocs.forEach((messageDoc) => {
        const message = messageDoc.data();
        const item = document.createElement("div");
        item.className = "chatMessage";
        const sender = document.createElement("strong");
        sender.textContent =
            message.senderId === currentUser?.uid
                ? "あなた"
                : activeMatch?.partnerName || "相手";
        const text = document.createElement("div");
        text.textContent = maskInappropriateText(message.text || "");
        item.append(sender, text);

        if (message.createdAt?.toDate) {
            const time = document.createElement("time");
            time.className = "chatMessageTime";
            time.dateTime = message.createdAt.toDate().toISOString();
            time.textContent = message.createdAt.toDate().toLocaleString("ja-JP");
            item.append(time);
        }

        messages.append(item);
    });
    messages.scrollTop = messages.scrollHeight;
}

document
    .getElementById("backToMatchesBtn")
    .addEventListener("click", showMatchList);

document
    .getElementById("sendMessageBtn")
    .addEventListener("click", async (event) => {
        const currentUser = auth.currentUser;
        const text = document.getElementById("messageInput").value.trim();
        if (!currentUser || !activeMatch || !text || chatBlocked) {
            return;
        }

        const matchId = activeMatch.id;
        const partnerId = activeMatch.partnerId;
        const sendButton = event.currentTarget;
        sendButton.disabled = true;
        try {
            await refreshModerationWords();
            const filteredText = maskInappropriateText(text);

            if (await isBlockedBetweenUsers(currentUser.uid, partnerId)) {
                setChatBlocked(true);
                return;
            }
            const matchRef = doc(db, "matches", matchId);
            const ownBlockRef = doc(
                db,
                "blocks",
                getBlockDocumentId(currentUser.uid, partnerId)
            );
            const partnerBlockRef = doc(
                db,
                "blocks",
                getBlockDocumentId(partnerId, currentUser.uid)
            );
            const messageRef = doc(
                collection(db, "matches", matchId, "messages")
            );
            const messageCreatedAt = new Date();
            const remaining = await runTransaction(db, async (transaction) => {
                const [matchSnapshot, ownBlockSnapshot, partnerBlockSnapshot] =
                    await Promise.all([
                        transaction.get(matchRef),
                        transaction.get(ownBlockRef),
                        transaction.get(partnerBlockRef)
                    ]);
                if (ownBlockSnapshot.exists() || partnerBlockSnapshot.exists()) {
                    throw new Error("ブロック中のユーザーには送信できません");
                }
                if (!matchSnapshot.exists()) {
                    throw new Error("マッチ情報が見つかりません");
                }

                const matchData = matchSnapshot.data();
                let countField;
                let unreadField;
                if (matchData.user1 === currentUser.uid) {
                    countField = "user1MessageCount";
                    unreadField = "user2Unread";
                } else if (matchData.user2 === currentUser.uid) {
                    countField = "user2MessageCount";
                    unreadField = "user1Unread";
                } else {
                    throw new Error("このマッチにメッセージを送信できません");
                }

                const messageCount = Math.max(
                    0,
                    Number(matchData[countField]) || 0
                );
                if (messageCount >= MAX_MESSAGES_PER_USER) {
                    return null;
                }

                transaction.set(messageRef, {
                    senderId: currentUser.uid,
                    text: filteredText,
                    createdAt: messageCreatedAt
                });
                transaction.update(matchRef, {
                    [countField]: messageCount + 1,
                    [unreadField]: (Number(matchData[unreadField]) || 0) + 1,
                    lastMessageAt: messageCreatedAt
                });
                return MAX_MESSAGES_PER_USER - messageCount - 1;
            });

            if (remaining === null) {
                const matchSnapshot = await getDoc(matchRef);
                if (matchSnapshot.exists() && activeMatch?.id === matchId) {
                    updateMessageLimitView(matchSnapshot.data(), currentUser.uid);
                }
                alert("送信上限に達しました");
                return;
            }

            if (activeMatch?.id === matchId) {
                const limitView = document.getElementById("messageRemain");
                limitView.textContent =
                    `残り送信回数 ${remaining}/${MAX_MESSAGES_PER_USER}`;
                limitView.dataset.remaining = String(remaining);
                document.getElementById("messageLimitNotice").classList.toggle(
                    "hidden",
                    remaining > 0
                );
                document.getElementById("lastMessageWarning").classList.toggle(
                    "hidden",
                    remaining !== 1
                );
                sendButton.disabled = remaining === 0;
                document.getElementById("messageInput").value = "";
            }
        } catch (error) {
            alert(error.message);
        } finally {
            if (activeMatch?.id === matchId) {
                sendButton.disabled = chatBlocked ||
                    Number(document.getElementById("messageRemain").dataset.remaining) <= 0;
            }
        }
    });

document
    .getElementById("reportUserBtn")
    .addEventListener("click", async (event) => {
        const currentUser = auth.currentUser;
        const match = activeMatch;
        if (!currentUser || !match) {
            return;
        }

        const reason = prompt(
            "通報理由\n\n暴言\n迷惑行為\nスパム\n個人情報要求\nその他"
        );
        if (!reason?.trim()) {
            return;
        }
        const detail = prompt("通報内容の詳細（任意）");
        if (detail === null) {
            return;
        }

        const reportButton = event.currentTarget;
        reportButton.disabled = true;
        try {
            await addDoc(collection(db, "reports"), {
                reporterId: currentUser.uid,
                targetUserId: match.partnerId,
                matchId: match.id,
                reason: reason.trim(),
                detail: detail.trim(),
                status: "open",
                createdAt: new Date()
            });

            if (
                auth.currentUser?.uid === currentUser.uid &&
                activeMatch?.id === match.id
            ) {
                alert("通報しました");
            }
        } catch (error) {
            alert(error.message);
        } finally {
            reportButton.disabled = false;
        }
    });

document
    .getElementById("blockUserBtn")
    .addEventListener("click", async (event) => {
        const currentUser = auth.currentUser;
        const match = activeMatch;
        if (!currentUser || !match) {
            return;
        }

        const blockButton = event.currentTarget;
        blockButton.disabled = true;
        try {
            await setDoc(doc(
                db,
                "blocks",
                getBlockDocumentId(currentUser.uid, match.partnerId)
            ), {
                fromUserId: currentUser.uid,
                toUserId: match.partnerId,
                createdAt: new Date()
            });

            if (
                auth.currentUser?.uid === currentUser.uid &&
                activeMatch?.id === match.id
            ) {
                alert("ブロックしました");
                await showMatchList();
                if (
                    !document
                        .getElementById("blockedUsersSection")
                        .classList.contains("hidden")
                ) {
                    await loadBlockedUsers();
                }
            }
        } catch (error) {
            alert(error.message);
            if (activeMatch?.id === match.id) {
                blockButton.disabled = false;
            }
        }
    });

document
    .getElementById("loadUsersBtn")
    .addEventListener("click", loadModeUsers);

document
    .getElementById("editModeProfileBtn")
    .addEventListener("click", editCurrentModeProfile);

function showCurrentUser() {

    const nicknameView = document.getElementById("nicknameView");
    const facultyView = document.getElementById("facultyView");
    const departmentView = document.getElementById("departmentView");
    const gradeView = document.getElementById("gradeView");
    const tagsView = document.getElementById("tagsView");
    const bioView = document.getElementById("bioView");
    const modeProfileArea = document.getElementById("modeProfileArea");
    const profileImageView = document.getElementById("profileImageView");
    const passButton = document.getElementById("passBtn");
    const likeButton = document.getElementById("likeBtn");

    passButton.disabled = true;
    likeButton.disabled = true;

    if (users.length === 0) {
        nicknameView.textContent = "ユーザーがいません";
        facultyView.textContent = "";
        departmentView.textContent = "";
        document.getElementById("genderView").textContent = "";
        gradeView.textContent = "";
        tagsView.textContent = "";
        bioView.textContent = "";
        modeProfileArea.textContent = "";
        profileImageView.removeAttribute("src");
        profileImageView.classList.add("hidden");
        return;
    }

    if (currentIndex >= users.length) {
        nicknameView.textContent = "全員見終わりました";
        facultyView.textContent = "";
        departmentView.textContent = "";
        document.getElementById("genderView").textContent = "";
        gradeView.textContent = "";
        tagsView.textContent = "";
        bioView.textContent = "";
        modeProfileArea.textContent = "";
        profileImageView.removeAttribute("src");
        profileImageView.classList.add("hidden");
        return;
    }

    const user = users[currentIndex];
    modeProfileArea.textContent = "";
    void loadModeProfile(user.id);
    nicknameView.textContent = user.nickname || "";
    facultyView.textContent = user.faculty || "";
    departmentView.textContent = user.department || "";
    document.getElementById("genderView").textContent =
        GENDER_LABELS[user.gender]
            ? `性別: ${GENDER_LABELS[user.gender]}`
            : "";
    gradeView.textContent = normalizeGrade(user.grade);
    tagsView.textContent = formatTags(user.tags);
    bioView.textContent = user.bio || "";
    if (user.profileImageUrl) {
        profileImageView.src = user.profileImageUrl;
        profileImageView.classList.remove("hidden");
    } else {
        profileImageView.removeAttribute("src");
        profileImageView.classList.add("hidden");
    }
    passButton.disabled = false;
    likeButton.disabled = false;
}

async function loadModeProfile(userId) {
    const area = document.getElementById("modeProfileArea");
    const mode = currentMode;
    const config = MODE_CONFIG[mode];

    if (!config) {
        area.textContent = "";
        return;
    }

    area.textContent = "読み込み中...";

    try {
        const profileDoc = await getDoc(
            doc(db, `${mode}Profiles`, userId)
        );
        if (currentMode !== mode || users[currentIndex]?.id !== userId) {
            return;
        }

        if (!profileDoc.exists()) {
            area.textContent = "プロフィール未登録";
            return;
        }

        const rawData = mode === "exchange" && users[currentIndex]?.exchangeProfile
            ? users[currentIndex].exchangeProfile
            : profileDoc.data();
        const data = maskModeProfile(rawData, mode);
        const heading = document.createElement("h4");
        heading.textContent = `${config.icon} ${config.title}モード`;
        area.replaceChildren(heading);

        if (mode === "exchange") {
            const compatibility = document.createElement("p");
            compatibility.textContent =
                `🌏 相性 ${Math.min(users[currentIndex].exchangeMatchScore, 100)}%`;
            area.append(compatibility);
        }

        config.fields.forEach(({ key, label, displayValues }) => {
            const paragraph = document.createElement("p");
            const value = data[key];
            const displayValue = Array.isArray(value)
                ? value.join("、")
                : displayValues?.[value] || maskInappropriateText(value);
            paragraph.textContent =
                `${label}: ${displayValue || "未設定"}`;
            area.append(paragraph);
        });

        if (
            mode === "exchange" &&
            users[currentIndex].exchangeCommonPoints.length > 0
        ) {
            const commonPointsHeading = document.createElement("h4");
            commonPointsHeading.textContent = "✨ 共通ポイント";
            area.append(commonPointsHeading);

            users[currentIndex].exchangeCommonPoints.forEach((point) => {
                const paragraph = document.createElement("p");
                paragraph.textContent =
                    `${point.learner}は${point.language}を学びたい` +
                    `・${point.speaker}は${point.language}を話せます`;
                area.append(paragraph);
            });
        }
    } catch (error) {
        if (currentMode === mode && users[currentIndex]?.id === userId) {
            area.textContent = "プロフィールを読み込めませんでした";
            alert(error.message);
        }
    }
}

document
    .getElementById("passBtn")
    .addEventListener("click", async (event) => {
        const currentUser = auth.currentUser;
        const targetUser = users[currentIndex];
        const mode = currentMode;

        if (!currentUser || !targetUser || !mode) {
            showModeSelect();
            return;
        }

        const passButton = event.currentTarget;
        passButton.disabled = true;
        try {
            await addDoc(collection(db, "passes"), {
                fromUserId: currentUser.uid,
                toUserId: targetUser.id,
                mode,
                createdAt: new Date()
            });

            if (
                auth.currentUser?.uid !== currentUser.uid ||
                currentMode !== mode
            ) {
                return;
            }

            currentIndex++;
            showCurrentUser();
        } catch (error) {
            alert(error.message);
            showCurrentUser();
        }
    });

document
    .getElementById("likeBtn")
    .addEventListener("click", async (event) => {

        const currentUser = auth.currentUser;
        const targetUser = users[currentIndex];
        const mode = currentMode;

        if (!currentUser || !targetUser || !mode) {
            alert("いいねするユーザーがいません");
            return;
        }

        const likeButton = event.currentTarget;
        likeButton.disabled = true;

        try {

            await addDoc(
                collection(db, "likes"),
                {
                    fromUserId: currentUser.uid,
                    toUserId: targetUser.id,
                    mode,
                    createdAt: new Date()
                }
            );

            const reverseQuery = query(
                collection(db, "likes"),
                where("fromUserId", "==", targetUser.id),
                where("toUserId", "==", currentUser.uid),
                where("mode", "==", mode)
            );
            const reverseLikes = await getDocs(reverseQuery);

            if (!reverseLikes.empty) {
                const [forwardMatches, reverseMatches] = await Promise.all([
                    getDocs(query(
                        collection(db, "matches"),
                        where("user1", "==", currentUser.uid),
                        where("user2", "==", targetUser.id)
                    )),
                    getDocs(query(
                        collection(db, "matches"),
                        where("user1", "==", targetUser.id),
                        where("user2", "==", currentUser.uid)
                    ))
                ]);
                const existingMatch =
                    forwardMatches.docs[0] || reverseMatches.docs[0];

                if (existingMatch) {
                    const matchRef = doc(db, "matches", existingMatch.id);
                    await runTransaction(db, async (transaction) => {
                        const matchSnapshot = await transaction.get(matchRef);
                        if (!matchSnapshot.exists()) {
                            throw new Error("マッチ情報が見つかりません");
                        }
                        const matchData = matchSnapshot.data();
                        const updates = {
                            modes: arrayUnion(mode)
                        };
                        [
                            "user1Unread",
                            "user2Unread",
                            "user1MessageCount",
                            "user2MessageCount"
                        ].forEach((field) => {
                            if (typeof matchData[field] !== "number") {
                                updates[field] = 0;
                            }
                        });
                        [
                            "user1SeenMatch",
                            "user2SeenMatch"
                        ].forEach((field) => {
                            if (typeof matchData[field] !== "boolean") {
                                updates[field] = false;
                            }
                        });
                        if (!matchData.createdAt) {
                            updates.createdAt = new Date();
                        }
                        transaction.update(matchRef, updates);
                    });
                } else {
                    await addDoc(
                        collection(db, "matches"),
                        {
                            user1: currentUser.uid,
                            user2: targetUser.id,
                            modes: [mode],
                            user1Unread: 0,
                            user2Unread: 0,
                            user1SeenMatch: false,
                            user2SeenMatch: false,
                            user1MessageCount: 0,
                            user2MessageCount: 0,
                            createdAt: new Date()
                        }
                    );
                }
                alert("🎉 マッチ成立！");
            }

            if (
                auth.currentUser?.uid !== currentUser.uid ||
                currentMode !== mode
            ) {
                return;
            }

            currentIndex++;
            showCurrentUser();

        } catch (error) {

            alert(error.message);
            showCurrentUser();

        }
    });
