import { initializeApp }
from "https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js";

import {
    getAuth,
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    signOut,
    onAuthStateChanged
}
from "https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js";

import {
    getFirestore,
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
    getStorage,
    ref,
    uploadBytes,
    getDownloadURL
}
from "https://www.gstatic.com/firebasejs/11.10.0/firebase-storage.js";

const firebaseConfig = {
    apiKey: "AIzaSyByNHgDn685QV2SYNSHjhP9pUM6qX3wVos",
    authDomain: "sai-match-ca3b1.firebaseapp.com",
    projectId: "sai-match-ca3b1",
    storageBucket: "sai-match-ca3b1.firebasestorage.app",
    messagingSenderId: "769433518324",
    appId: "1:769433518324:web:75de9d9ea210116b9bdea1",
    measurementId: "G-SF1R9LH0NR"
};

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);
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
let unsubscribeGroupSuggestions = null;
let unsubscribeGroupSchedules = null;
let groupSuggestionRefreshTimer = null;
let groupSuggestionRenderId = 0;
let groupSuggestionsListenerId = 0;
let groupDetailLoadId = 0;
let currentGroupDetails = null;
let sharedGroupSuggestionsById = new Map();
let groupSchedulesById = new Map();
let moderationWords = [];
let unsubscribeModerationSettings = null;
const MAX_MESSAGES_PER_USER = 5;
const MATCHES_PER_PAGE = 5;
const PROFILE_IMAGE_SIZE = 512;
const MAX_PROFILE_IMAGE_SOURCE_SIZE = 20 * 1024 * 1024;
const GROUP_SUGGESTION_MODES = ["relationship", "hobby", "exchange"];
const MAX_GROUP_SUGGESTIONS = 12;
const GROUP_SUGGESTION_REFRESH_UTC_HOUR = 15;
const JAPAN_TIMEZONE_OFFSET_HOURS = 9;
const GROUP_SUGGESTION_CACHE_PREFIX = "groupSuggestions:";
const GROUP_WEEKDAYS = [
    { key: "mon", label: "月曜日" },
    { key: "tue", label: "火曜日" },
    { key: "wed", label: "水曜日" },
    { key: "thu", label: "木曜日" },
    { key: "fri", label: "金曜日" }
];

function getModerationWords(snapshot) {
    const words = snapshot.exists() ? snapshot.data()?.ngWords : [];
    return Array.isArray(words)
        ? words.filter((word) => typeof word === "string" && word.trim())
            .map((word) => word.trim())
        : [];
}

async function refreshModerationWords() {
    const snapshot = await getDoc(doc(db, "settings", "moderation"));
    moderationWords = getModerationWords(snapshot);
    return moderationWords;
}

function listenToModerationSettings() {
    unsubscribeModerationSettings?.();
    unsubscribeModerationSettings = onSnapshot(
        doc(db, "settings", "moderation"),
        (snapshot) => {
            moderationWords = getModerationWords(snapshot);
        },
        (error) => {
            alert(`NGワードを読み込めませんでした: ${error.message}`);
        }
    );
}

function maskInappropriateText(value) {
    if (typeof value !== "string" || !value) {
        return value;
    }

    return moderationWords.reduce((filteredText, word) => {
        const escapedWord = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        return filteredText.replace(
            new RegExp(escapedWord, "gi"),
            "*".repeat(word.length)
        );
    }, value);
}

function maskUserProfile(profile) {
    if (!profile || typeof profile !== "object") {
        return profile;
    }

    return {
        ...profile,
        nickname: maskInappropriateText(profile.nickname),
        faculty: maskInappropriateText(profile.faculty),
        department: maskInappropriateText(profile.department),
        bio: maskInappropriateText(profile.bio)
    };
}

function maskModeProfile(profile, mode) {
    const config = MODE_CONFIG[mode];
    if (!profile || !config) {
        return profile;
    }

    const maskedProfile = { ...profile };
    config.fields.forEach((field) => {
        if (field.displayValues || field.inputType === "checkboxes") {
            return;
        }
        const { key } = field;
        const value = profile[key];
        maskedProfile[key] = Array.isArray(value)
            ? value.map(maskInappropriateText)
            : maskInappropriateText(value);
    });
    return maskedProfile;
}
const GROUP_TIME_SLOTS = GROUP_WEEKDAYS.flatMap(({ key }) => [
    ...[1, 2, 3, 4, 5].map((period) => `${key}_${period}`),
    `${key}_after`
]);
const GENDER_LABELS = {
    male: "男性",
    female: "女性",
    other: "その他",
    no_answer: "回答しない"
};
const MODE_CONFIG = {
    relationship: {
        title: "友人探し",
        icon: "❤️",
        profilePageId: "relationshipProfilePage",
        fields: [
            {
                key: "targetGender",
                label: "表示したい性別",
                inputId: "targetGender",
                displayValues: {
                    male: "男性",
                    female: "女性",
                    other: "その他/回答しない",
                    all: "すべて"
                }
            },
            { key: "weekendStyle", label: "休日", inputId: "weekendStyle" },
            {
                key: "idealPartner",
                label: "どんな人と会いたい？",
                inputId: "idealPartner"
            }
        ]
    },
    study: {
        title: "学習",
        icon: "📚",
        profilePageId: "studyProfilePage",
        fields: [
            { key: "studyTopic", label: "学習内容", inputId: "studyTopic" },
            {
                key: "studyFrequency",
                label: "頻度",
                inputId: "studyFrequency",
                displayValues: {
                    week1: "週1回",
                    week2: "週2回",
                    week3: "週3回以上"
                }
            },
            { key: "studyGoal", label: "目標", inputId: "studyGoal" }
        ]
    },
    hobby: {
        title: "趣味",
        icon: "🎮",
        profilePageId: "hobbyProfilePage",
        fields: [
            { key: "hobby", label: "好きな趣味", inputId: "hobby" },
            {
                key: "frequency",
                label: "活動頻度",
                inputId: "hobbyFrequency"
            },
            {
                key: "activity",
                label: "一緒にやりたいこと",
                inputId: "hobbyActivity"
            }
        ]
    },
    career: {
        title: "就活",
        icon: "💼",
        profilePageId: "careerProfilePage",
        fields: [
            {
                key: "graduateYear",
                label: "卒業年度",
                inputId: "graduateYear"
            },
            { key: "industry", label: "志望業界", inputId: "industry" },
            {
                key: "consultation",
                label: "相談したい内容",
                inputId: "consultation"
            }
        ]
    },
    exchange: {
        title: "国際交流",
        icon: "🌏",
        profilePageId: "exchangeProfilePage",
        fields: [
            {
                key: "exchangeType",
                label: "属性",
                inputId: "exchangeType",
                displayValues: {
                    international: "留学生",
                    japanese: "日本人学生"
                }
            },
            {
                key: "speakLanguages",
                label: "話せる言語",
                inputId: "exchangeSpeakLanguages",
                inputType: "checkboxes"
            },
            {
                key: "learnLanguages",
                label: "学びたい言語",
                inputId: "exchangeLearnLanguages",
                inputType: "checkboxes"
            },
            {
                key: "purpose",
                label: "国際交流目的",
                inputId: "exchangePurpose",
                displayValues: {
                    "友達作り": "友達作り",
                    "語学学習": "語学学習",
                    "文化交流": "文化交流",
                    "イベント参加": "イベント参加"
                }
            }
        ]
    }
};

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

function stopListeningToGroupSuggestions() {
    if (unsubscribeGroupSuggestions) {
        unsubscribeGroupSuggestions();
        unsubscribeGroupSuggestions = null;
    }
    if (unsubscribeGroupSchedules) {
        unsubscribeGroupSchedules();
        unsubscribeGroupSchedules = null;
    }
    groupSuggestionsListenerId++;
    groupSuggestionRenderId++;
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

function normalizeGrade(grade) {
    if (typeof grade !== "string" && typeof grade !== "number") {
        return "";
    }

    const value = String(grade).trim().toUpperCase();
    const legacyGrade = value.match(/^([1-4])(?:年)?$/);
    if (legacyGrade) {
        return `B${legacyGrade[1]}`;
    }
    return /^(B[1-4]|M[1-2]|D[1-3])$/.test(value) ? value : "";
}

function getGroupSuggestionPeriodKey(date = new Date()) {
    const periodDate = new Date(date.getTime());
    periodDate.setUTCHours(
        periodDate.getUTCHours() + JAPAN_TIMEZONE_OFFSET_HOURS
    );
    const year = periodDate.getUTCFullYear();
    const month = String(periodDate.getUTCMonth() + 1).padStart(2, "0");
    const day = String(periodDate.getUTCDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
}

function shuffleItems(items) {
    const shuffled = [...items];
    for (let index = shuffled.length - 1; index > 0; index--) {
        const randomIndex = Math.floor(Math.random() * (index + 1));
        [shuffled[index], shuffled[randomIndex]] =
            [shuffled[randomIndex], shuffled[index]];
    }
    return shuffled;
}

function pickGroupMembers(pool, count, excludedIds) {
    const available = shuffleItems(
        pool.filter((profile) => !excludedIds.has(profile.id))
    );
    if (available.length < count) {
        return null;
    }
    return available.slice(0, count);
}

function hasMixedGrades(members) {
    return new Set(members.map((profile) => profile.normalizedGrade)).size > 1;
}

function areGroupsTooSimilar(first, second) {
    const secondIds = new Set(second.members);
    const commonCount = first.members.filter((id) => secondIds.has(id)).length;
    return commonCount / Math.max(first.members.length, second.members.length) >= 0.5;
}

function createGroupCandidate(
    type,
    gradeType,
    currentProfile,
    allProfiles,
    mutualProfiles
) {
    const genderOf = (profile) => {
        if (profile.gender === "male" || profile.gender === "female") {
            return profile.gender;
        }
        return "other";
    };
    const baseProfiles = allProfiles.filter((profile) =>
        profile.id !== currentProfile.id &&
        (
            gradeType !== "same" ||
            profile.normalizedGrade === currentProfile.normalizedGrade
        )
    );
    const baseMutualProfiles = mutualProfiles.filter((profile) =>
        gradeType !== "same" ||
        profile.normalizedGrade === currentProfile.normalizedGrade
    );

    for (let attempt = 0; attempt < 12; attempt++) {
        const selected = [currentProfile];
        const selectedIds = new Set([currentProfile.id]);
        const addRequired = (gender, count) => {
            const picked = pickGroupMembers(
                baseMutualProfiles.filter((profile) => genderOf(profile) === gender),
                count,
                selectedIds
            );
            if (!picked) {
                return false;
            }
            picked.forEach((profile) => {
                selected.push(profile);
                selectedIds.add(profile.id);
            });
            return true;
        };
        const addFromAllUsers = (gender, count) => {
            const picked = pickGroupMembers(
                baseProfiles.filter((profile) => genderOf(profile) === gender),
                count,
                selectedIds
            );
            if (!picked) {
                return false;
            }
            picked.forEach((profile) => {
                selected.push(profile);
                selectedIds.add(profile.id);
            });
            return true;
        };

        if (type === "male" || type === "female") {
            if (currentProfile.gender !== type || !addRequired(type, 2)) {
                continue;
            }
            if (!addFromAllUsers(type, 4 - selected.length)) {
                continue;
            }
        } else {
            const neutralUser = genderOf(currentProfile) === "other";
            let requiredGenderCounts;
            if (neutralUser) {
                requiredGenderCounts = shuffleItems([
                    { male: 1, female: 2 },
                    { male: 2, female: 1 }
                ])[0];
            } else {
                const oppositeGender = currentProfile.gender === "male"
                    ? "female"
                    : "male";
                requiredGenderCounts = {
                    [currentProfile.gender]: 1,
                    [oppositeGender]: 2
                };
            }

            if (
                !addRequired("male", requiredGenderCounts.male) ||
                !addRequired("female", requiredGenderCounts.female)
            ) {
                continue;
            }

            const neutralCandidates = baseProfiles.filter(
                (profile) => genderOf(profile) === "other"
            );
            const mixedGenderTargets = neutralUser
                ? [
                    { male: 2, female: 3, other: 1 },
                    { male: 3, female: 2, other: 1 }
                ]
                : [
                    { male: 3, female: 3, other: 0 },
                    ...(neutralCandidates.length > 0
                        ? [
                            { male: 2, female: 3, other: 1 },
                            { male: 3, female: 2, other: 1 }
                        ]
                        : [])
                ];
            let completed = false;
            for (const target of shuffleItems(mixedGenderTargets)) {
                const checkpoint = [...selected];
                const checkpointIds = new Set(selectedIds);
                if (
                    addFromAllUsers("male", target.male -
                        selected.filter((profile) => genderOf(profile) === "male").length) &&
                    addFromAllUsers("female", target.female -
                        selected.filter((profile) => genderOf(profile) === "female").length) &&
                    addFromAllUsers("other", target.other -
                        selected.filter((profile) => genderOf(profile) === "other").length)
                ) {
                    completed = true;
                    break;
                }
                selected.splice(0, selected.length, ...checkpoint);
                selectedIds.clear();
                checkpointIds.forEach((id) => selectedIds.add(id));
            }
            if (!completed) {
                continue;
            }
        }

        if (
            selected.length !== (type === "mixed" ? 6 : 4) ||
            (gradeType === "mixed" && !hasMixedGrades(selected))
        ) {
            continue;
        }

        return {
            type,
            grade: gradeType,
            members: selected.map((profile) => profile.id)
        };
    }
    return null;
}

async function getMutualLikes() {
    const currentUser = auth.currentUser;
    if (!currentUser) {
        throw new Error("ログインしてください");
    }

    const [likesSent, likesReceived] = await Promise.all([
        getDocs(query(
            collection(db, "likes"),
            where("fromUserId", "==", currentUser.uid)
        )),
        getDocs(query(
            collection(db, "likes"),
            where("toUserId", "==", currentUser.uid)
        ))
    ]);
    const sentPairs = new Set();
    likesSent.forEach((likeDoc) => {
        const like = likeDoc.data();
        if (
            GROUP_SUGGESTION_MODES.includes(like.mode) &&
            like.toUserId
        ) {
            sentPairs.add(`${like.mode}:${like.toUserId}`);
        }
    });

    return [...new Set(likesReceived.docs
        .map((likeDoc) => likeDoc.data())
        .filter((like) =>
            GROUP_SUGGESTION_MODES.includes(like.mode) &&
            like.fromUserId &&
            sentPairs.has(`${like.mode}:${like.fromUserId}`)
        )
        .map((like) => like.fromUserId)
        .filter((userId) => userId !== currentUser.uid))];
}

async function getUserProfiles(userIds) {
    return Promise.all(userIds.map(async (userId) => {
        const snapshot = await getDoc(doc(db, "users", userId));
        return snapshot.exists()
            ? { id: userId, ...maskUserProfile(snapshot.data()) }
            : null;
    }));
}

async function generateGroups() {
    const currentUser = auth.currentUser;
    if (!currentUser) {
        throw new Error("ログインしてください");
    }

    const [
        mutualIds,
        usersSnapshot,
        blockedByCurrentUser,
        blockingCurrentUser
    ] = await Promise.all([
        getMutualLikes(),
        getDocs(collection(db, "users")),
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
        return [];
    }

    const excludedIds = new Set([
        currentUser.uid,
        ...blockedByCurrentUser.docs.map((blockDoc) =>
            blockDoc.data().toUserId
        ),
        ...blockingCurrentUser.docs.map((blockDoc) =>
            blockDoc.data().fromUserId
        )
    ]);
    const allProfiles = usersSnapshot.docs
        .map((userDoc) => {
            const profile = maskUserProfile(userDoc.data());
            return {
                id: userDoc.id,
                ...profile,
                normalizedGrade: normalizeGrade(profile.grade)
            };
        })
        .filter((profile) =>
            !excludedIds.has(profile.id) &&
            profile.normalizedGrade &&
            ["male", "female", "other", "no_answer"].includes(profile.gender)
        );
    const currentSnapshot = usersSnapshot.docs.find(
        (userDoc) => userDoc.id === currentUser.uid
    );
    if (!currentSnapshot) {
        throw new Error("プロフィールが見つかりません");
    }
    const currentProfileData = maskUserProfile(currentSnapshot.data());
    const currentProfile = {
        id: currentUser.uid,
        ...currentProfileData,
        normalizedGrade: normalizeGrade(currentProfileData.grade)
    };
    if (
        !currentProfile.normalizedGrade ||
        !["male", "female", "other", "no_answer"].includes(currentProfile.gender)
    ) {
        throw new Error("グループ候補を作るには、プロフィールで性別と学年を登録してください");
    }
    allProfiles.push(currentProfile);

    const profilesById = new Map(
        allProfiles.map((profile) => [profile.id, profile])
    );
    const mutualProfiles = mutualIds
        .map((userId) => profilesById.get(userId))
        .filter((profile) =>
            profile &&
            ["male", "female", "other", "no_answer"].includes(profile.gender)
        );
    const eligibleTypes = currentProfile.gender === "male"
        ? ["mixed", "male"]
        : currentProfile.gender === "female"
            ? ["mixed", "female"]
            : ["mixed"];
    const categories = [
        ["mixed", "same"],
        ["male", "same"],
        ["female", "same"],
        ["mixed", "mixed"],
        ["male", "mixed"],
        ["female", "mixed"]
    ].filter(([type]) => eligibleTypes.includes(type));
    const groups = [];

    for (let round = 0; round < 2; round++) {
        for (const [type, gradeType] of categories) {
            if (groups.length >= MAX_GROUP_SUGGESTIONS) {
                return groups;
            }
            for (let attempt = 0; attempt < 24; attempt++) {
                const candidate = createGroupCandidate(
                    type,
                    gradeType,
                    currentProfile,
                    allProfiles,
                    mutualProfiles
                );
                if (
                    candidate &&
                    !groups.some((existing) =>
                        areGroupsTooSimilar(existing, candidate)
                    )
                ) {
                    groups.push(candidate);
                    break;
                }
            }
        }
    }
    return groups;
}

function getGroupSuggestionsCacheKey(userId) {
    return `${GROUP_SUGGESTION_CACHE_PREFIX}${userId}`;
}

function readGroupSuggestionsCache(userId) {
    const cache = localStorage.getItem(getGroupSuggestionsCacheKey(userId));
    if (!cache) {
        return null;
    }
    try {
        const parsed = JSON.parse(cache);
        if (
            parsed.periodKey === getGroupSuggestionPeriodKey() &&
            Array.isArray(parsed.groups) &&
            parsed.groups.length <= MAX_GROUP_SUGGESTIONS &&
            parsed.groups.every((group) =>
                isValidGroupSuggestion(group, userId)
            )
        ) {
            return parsed.groups;
        }
    } catch (error) {
        localStorage.removeItem(getGroupSuggestionsCacheKey(userId));
    }
    return null;
}

function isValidGroupSuggestion(group, userId) {
    if (
        !group ||
        !["mixed", "male", "female"].includes(group.type) ||
        !["same", "mixed"].includes(group.grade) ||
        !Array.isArray(group.members)
    ) {
        return false;
    }

    const expectedMemberCount = group.type === "mixed" ? 6 : 4;
    return group.members.length === expectedMemberCount &&
        group.members.every((memberId) => typeof memberId === "string") &&
        new Set(group.members).size === group.members.length &&
        group.members.includes(userId);
}

function getGroupSuggestionId(group) {
    return encodeURIComponent(JSON.stringify([
        group.type,
        group.grade,
        [...group.members].sort()
    ]));
}

function getGroupScheduleId(group) {
    return encodeURIComponent(JSON.stringify([...group.members].sort()));
}

function getGroupScheduleCollection() {
    return collection(db, "groupSchedules");
}

function isValidGroupSchedule(schedule, userId) {
    if (
        !isValidGroupSuggestion(schedule, userId) ||
        !Array.isArray(schedule.joinedMembers) ||
        !Array.isArray(schedule.availability)
    ) {
        return false;
    }

    return schedule.joinedMembers.every((memberId) =>
        schedule.members.includes(memberId)
    ) &&
        new Set(schedule.joinedMembers).size ===
            schedule.joinedMembers.length &&
        schedule.availability.every((entry) =>
            entry &&
            schedule.members.includes(entry.userId) &&
            schedule.joinedMembers.includes(entry.userId) &&
            Array.isArray(entry.slots) &&
            new Set(entry.slots).size === entry.slots.length &&
            entry.slots.every((slot) => GROUP_TIME_SLOTS.includes(slot))
        ) &&
        new Set(schedule.availability.map((entry) => entry.userId)).size ===
            schedule.availability.length &&
        schedule.meetingSlot === getCommonGroupTimeSlot(
            schedule.members,
            schedule.availability
        );
}

function getCommonGroupTimeSlot(members, availability) {
    const availabilityByMember = new Map(
        availability.map((entry) => [entry.userId, new Set(entry.slots)])
    );
    if (!members.every((memberId) => availabilityByMember.has(memberId))) {
        return null;
    }
    return GROUP_TIME_SLOTS.find((slot) =>
        members.every((memberId) => availabilityByMember.get(memberId).has(slot))
    ) || null;
}

function formatGroupTimeSlot(slot) {
    if (!slot) {
        return "";
    }
    const [dayKey, period] = slot.split("_");
    const day = GROUP_WEEKDAYS.find(({ key }) => key === dayKey);
    return period === "after"
        ? `${day?.label || ""} 授業終了後`
        : `${day?.label || ""}${period}限`;
}

function getGroupScheduleSummary(schedule) {
    if (!schedule) {
        return "";
    }

    const joinedCount = schedule.joinedMembers.length;
    if (joinedCount < schedule.members.length) {
        return `参加希望 ${joinedCount}/${schedule.members.length}`;
    }
    if (schedule.meetingSlot) {
        return `決定済み：${formatGroupTimeSlot(schedule.meetingSlot)}`;
    }
    if (schedule.availability.length === schedule.members.length) {
        return "全員登録済み・共通枠なし";
    }
    return `日時登録済み ${schedule.availability.length}/${schedule.members.length}`;
}

function getSharedGroupSuggestionsCollection(periodKey) {
    return collection(db, "groupSuggestions", periodKey, "groups");
}

async function publishSharedGroupSuggestions(groups, userId) {
    const periodKey = getGroupSuggestionPeriodKey();
    const groupCollection = getSharedGroupSuggestionsCollection(periodKey);
    await Promise.all(groups.map((group) => {
        if (!isValidGroupSuggestion(group, userId)) {
            throw new Error("共有するグループ候補の内容が不正です");
        }

        const members = [...group.members].sort();
        return setDoc(
            doc(groupCollection, getGroupSuggestionId(group)),
            {
                type: group.type,
                grade: group.grade,
                members
            }
        );
    }));
}

function listenToSharedGroupSuggestions(userId) {
    stopListeningToGroupSuggestions();
    const listenerId = groupSuggestionsListenerId;
    const scheduleError = document.getElementById("groupSchedulesLoadError");
    scheduleError.classList.add("hidden");
    scheduleError.textContent = "";
    const groupCollection = getSharedGroupSuggestionsCollection(
        getGroupSuggestionPeriodKey()
    );
    const sharedGroupsQuery = query(
        groupCollection,
        where("members", "array-contains", userId)
    );
    const list = document.getElementById("groupSuggestionsList");
    list.textContent = "共有グループを読み込み中...";

    unsubscribeGroupSuggestions = onSnapshot(
        sharedGroupsQuery,
        (snapshot) => {
            if (
                listenerId !== groupSuggestionsListenerId ||
                auth.currentUser?.uid !== userId ||
                document.getElementById("groupSuggestionsPage")
                    .classList.contains("hidden")
            ) {
                return;
            }
            sharedGroupSuggestionsById = new Map(
                snapshot.docs
                    .map((groupDoc) => ({
                        id: groupDoc.id,
                        ...groupDoc.data()
                    }))
                    .filter((group) => isValidGroupSuggestion(group, userId))
                    .map((group) => [group.id, group])
            );
            renderSharedGroupSuggestions(userId, list);
        },
        (error) => {
            if (
                listenerId === groupSuggestionsListenerId &&
                auth.currentUser?.uid === userId &&
                !document.getElementById("groupSuggestionsPage")
                    .classList.contains("hidden")
            ) {
                list.textContent =
                    `共有グループを読み込めませんでした: ${error.message}`;
            }
        }
    );

    const sharedSchedulesQuery = query(
        getGroupScheduleCollection(),
        where("members", "array-contains", userId)
    );
    unsubscribeGroupSchedules = onSnapshot(
        sharedSchedulesQuery,
        (snapshot) => {
            if (
                listenerId !== groupSuggestionsListenerId ||
                auth.currentUser?.uid !== userId ||
                document.getElementById("groupSuggestionsPage")
                    .classList.contains("hidden")
            ) {
                return;
            }
            groupSchedulesById = new Map(
                snapshot.docs
                    .map((scheduleDoc) => ({
                        id: scheduleDoc.id,
                        ...scheduleDoc.data()
                    }))
                    .filter((schedule) =>
                        isValidGroupSchedule(schedule, userId)
                    )
                    .map((schedule) => [schedule.id, schedule])
            );
            scheduleError.classList.add("hidden");
            scheduleError.textContent = "";
            renderSharedGroupSuggestions(userId, list);
        },
        (error) => {
            if (
                listenerId === groupSuggestionsListenerId &&
                auth.currentUser?.uid === userId &&
                !document.getElementById("groupSuggestionsPage")
                    .classList.contains("hidden")
            ) {
                scheduleError.textContent =
                    `参加中グループを読み込めませんでした: ${error.message}`;
                scheduleError.classList.remove("hidden");
            }
        }
    );
}

function renderSharedGroupSuggestions(userId, list) {
    const groupsById = new Map();
    [...sharedGroupSuggestionsById.values()]
        .sort((first, second) => first.id.localeCompare(second.id))
        .forEach((candidate) => {
            const groupId = getGroupScheduleId(candidate);
            if (!groupsById.has(groupId)) {
                groupsById.set(groupId, { ...candidate, id: groupId });
            }
        });
    groupSchedulesById.forEach((schedule, groupId) => {
        groupsById.set(groupId, {
            ...(groupsById.get(groupId) || schedule),
            id: groupId,
            schedule
        });
    });
    const groups = [...groupsById.values()]
        .map((group) => ({
            ...group,
            schedule: groupSchedulesById.get(group.id) || null
        }))
        .sort((first, second) => first.id.localeCompare(second.id));

    renderGroupSuggestions(groups, userId).catch((error) => {
        if (
            auth.currentUser?.uid === userId &&
            !document.getElementById("groupSuggestionsPage")
                .classList.contains("hidden")
        ) {
            list.textContent =
                `共有グループを表示できませんでした: ${error.message}`;
        }
    });
    if (
        currentGroupDetails &&
        currentGroupDetails.members.includes(userId)
    ) {
        currentGroupDetails.schedule =
            groupSchedulesById.get(currentGroupDetails.id) || null;
        renderGroupScheduleControls(currentGroupDetails, userId);
    }
}

async function renderGroupSuggestions(groups, userId) {
    const renderId = ++groupSuggestionRenderId;
    const list = document.getElementById("groupSuggestionsList");
    if (groups.length === 0) {
        list.textContent = "条件に合うグループ候補がありません";
        return;
    }

    list.textContent = "メンバーを読み込み中...";
    const profileIds = [...new Set(groups.flatMap((group) => group.members))];
    const profiles = await getUserProfiles(profileIds);
    if (
        renderId !== groupSuggestionRenderId ||
        auth.currentUser?.uid !== userId ||
        document.getElementById("groupSuggestionsPage").classList.contains("hidden")
    ) {
        return;
    }
    const profilesById = new Map(
        profiles.filter(Boolean).map((profile) => [profile.id, profile])
    );
    list.replaceChildren();

    groups.forEach((group, index) => {
        const card = document.createElement("section");
        card.className = "groupSuggestion";
        card.tabIndex = 0;
        card.setAttribute("role", "button");
        const title = group.schedule
            ? `参加中グループ${index + 1}`
            : `グループ候補${index + 1}`;
        card.setAttribute(
            "aria-label",
            `${title}の詳細を表示`
        );
        const openDetails = () => {
            showGroupDetails(group, index, userId);
        };
        card.addEventListener("click", openDetails);
        card.addEventListener("keydown", (event) => {
            if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                openDetails();
            }
        });
        const heading = document.createElement("h3");
        heading.textContent = title;
        const tags = document.createElement("p");
        tags.className = "groupSuggestionTags";
        const typeTag = document.createElement("span");
        typeTag.textContent = group.type === "mixed"
            ? "👥 男女混合"
            : group.type === "male"
                ? "👨 男性限定"
                : "👩 女性限定";
        const gradeTag = document.createElement("span");
        gradeTag.textContent = group.grade === "same"
            ? "🎓 同学年"
            : "🎓 学年混合";
        tags.append(typeTag, gradeTag);
        if (group.schedule) {
            const scheduleTag = document.createElement("span");
            scheduleTag.textContent =
                getGroupScheduleSummary(group.schedule);
            tags.append(scheduleTag);
        }
        const members = document.createElement("ul");
        members.className = "groupSuggestionMembers";
        group.members.forEach((userId) => {
            const member = document.createElement("li");
            const profile = profilesById.get(userId);
            member.textContent = profile?.nickname || "名前未設定";
            members.append(member);
        });
        card.append(heading, tags, members);
        list.append(card);
    });
}

function renderGroupScheduleControls(group, userId) {
    const schedule = groupSchedulesById.get(group.id) || null;
    const joinButton = document.getElementById("joinGroupBtn");
    const status = document.getElementById("groupScheduleStatus");
    const availabilitySection = document.getElementById(
        "groupAvailabilitySection"
    );
    const availabilityMembers = document.getElementById(
        "groupAvailabilityMembers"
    );
    const availabilitySlots = document.getElementById(
        "groupAvailabilitySlots"
    );
    const saveButton = document.getElementById("saveGroupAvailabilityBtn");

    group.schedule = schedule;
    joinButton.disabled = false;
    saveButton.disabled = false;
    saveButton.textContent = "日時を登録";
    availabilitySection.classList.add("hidden");
    availabilityMembers.replaceChildren();

    if (!schedule) {
        availabilitySlots.dataset.groupId = "";
        availabilitySlots
            .querySelectorAll('input[name="groupAvailabilitySlot"]')
            .forEach((input) => {
                input.disabled = false;
            });
        joinButton.classList.remove("hidden");
        joinButton.textContent = "このグループに参加";
        status.textContent = "全員の参加希望がそろうと日時を登録できます。";
        return;
    }

    const joinedMembers = new Set(schedule.joinedMembers);
    const hasJoined = joinedMembers.has(userId);
    const allMembersJoined = schedule.members.every((memberId) =>
        joinedMembers.has(memberId)
    );
    joinButton.classList.toggle("hidden", allMembersJoined);
    joinButton.textContent = hasJoined
        ? "参加希望を取り消す"
        : "このグループに参加";
    status.textContent = allMembersJoined
        ? "全員の参加希望がそろいました。参加可能な時間を選んで登録してください。"
        : `参加希望 ${joinedMembers.size}/${schedule.members.length}人`;

    if (!allMembersJoined) {
        availabilitySlots.dataset.groupId = "";
        return;
    }

    availabilitySection.classList.remove("hidden");
    const availabilityByMember = new Map(
        schedule.availability.map((entry) => [entry.userId, entry])
    );
    const profilesById = group.profilesById || new Map();
    schedule.members.forEach((memberId) => {
        const item = document.createElement("li");
        const nickname = profilesById.get(memberId)?.nickname || "名前未設定";
        const isRegistered = availabilityByMember.has(memberId);
        const name = document.createElement("span");
        name.textContent = nickname;
        const statusTag = document.createElement("span");
        statusTag.className = "groupStatusTag";
        statusTag.textContent = isRegistered ? "日時登録済み" : "未登録";
        item.append(name, statusTag);
        availabilityMembers.append(item);
    });

    if (schedule.meetingSlot) {
        status.textContent =
            `決定済み：${formatGroupTimeSlot(schedule.meetingSlot)}`;
        saveButton.disabled = true;
        saveButton.textContent = "日時決定済み";
    } else if (schedule.availability.length === schedule.members.length) {
        status.textContent =
            "全員が日時登録済みですが、共通の時間がありません。参加可能な時間を変更してください。";
    } else {
        status.textContent =
            `日時登録済み ${schedule.availability.length}/${schedule.members.length}人`;
    }

    availabilitySlots
        .querySelectorAll('input[name="groupAvailabilitySlot"]')
        .forEach((input) => {
            input.disabled = Boolean(schedule.meetingSlot);
        });
    if (availabilitySlots.dataset.groupId === group.id) {
        return;
    }
    availabilitySlots.dataset.groupId = group.id;
    availabilitySlots.replaceChildren();
    const savedSlots = availabilityByMember.get(userId)?.slots || [];
    GROUP_WEEKDAYS.forEach(({ key, label }) => {
        const fieldset = document.createElement("fieldset");
        fieldset.className = "groupTimeSlotGroup";
        const legend = document.createElement("legend");
        legend.textContent = label;
        fieldset.append(legend);

        const daySlots = GROUP_TIME_SLOTS.filter((slot) =>
            slot.startsWith(`${key}_`)
        );
        daySlots.forEach((slot, index) => {
            const inputId = `groupAvailabilitySlot${GROUP_TIME_SLOTS.indexOf(slot)}`;
            const labelElement = document.createElement("label");
            const input = document.createElement("input");
            input.type = "checkbox";
            input.name = "groupAvailabilitySlot";
            input.value = slot;
            input.id = inputId;
            input.checked = savedSlots.includes(slot);
            input.disabled = Boolean(schedule.meetingSlot);
            labelElement.htmlFor = inputId;
            labelElement.append(input);
            labelElement.append(
                document.createTextNode(index < 5
                    ? `${index + 1}限`
                    : "授業終了後")
            );
            fieldset.append(labelElement);
        });
        availabilitySlots.append(fieldset);
    });
}

async function showGroupDetails(group, index, userId) {
    if (
        auth.currentUser?.uid !== userId ||
        !Array.isArray(group.members) ||
        !group.members.includes(userId)
    ) {
        return;
    }

    const loadId = ++groupDetailLoadId;
    const groupId = group.id || getGroupScheduleId(group);
    currentGroupDetails = {
        ...group,
        id: groupId,
        schedule: groupSchedulesById.get(groupId) || null
    };
    document.getElementById("groupSuggestionsList").classList.add("hidden");
    document.getElementById("groupDetailPage").classList.remove("hidden");
    document.getElementById("groupDetailHeading").textContent =
        `${currentGroupDetails.schedule ? "参加中グループ" : "グループ候補"}${index + 1}の詳細`;
    document.getElementById("groupAvailabilitySlots").dataset.groupId = "";
    const typeLabel = group.type === "mixed"
        ? "👥 男女混合"
        : group.type === "male"
            ? "👨 男性限定"
            : "👩 女性限定";
    const gradeLabel = group.grade === "same"
        ? "🎓 同学年"
        : "🎓 学年混合";
    const tags = document.getElementById("groupDetailTags");
    tags.replaceChildren();
    [typeLabel, gradeLabel].forEach((label) => {
        const tag = document.createElement("span");
        tag.textContent = label;
        tags.append(tag);
    });

    const members = document.getElementById("groupDetailMembers");
    members.textContent = "メンバーを読み込み中...";
    try {
        const profiles = await getUserProfiles(group.members);
        if (
            loadId !== groupDetailLoadId ||
            auth.currentUser?.uid !== userId ||
            document.getElementById("groupDetailPage").classList.contains("hidden")
        ) {
            return;
        }

        currentGroupDetails.profilesById = new Map(
            profiles.filter(Boolean).map((profile) => [profile.id, profile])
        );
        members.replaceChildren();
        profiles.forEach((profile) => {
            const item = document.createElement("li");
            if (!profile) {
                item.textContent = "プロフィールを取得できません";
            } else {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "groupDetailMemberButton";
                button.textContent = profile.nickname || "名前未設定";
                button.addEventListener("click", () => {
                    showGroupMemberProfile(profile.id);
                });
                item.append(button);
            }
            members.append(item);
        });
        renderGroupScheduleControls(currentGroupDetails, userId);
    } catch (error) {
        if (loadId === groupDetailLoadId) {
            members.textContent = `メンバーを読み込めませんでした: ${error.message}`;
        }
    }
}

function areSameGroupMembers(first, second) {
    return Array.isArray(first) &&
        Array.isArray(second) &&
        first.length === second.length &&
        new Set(first).size === first.length &&
        new Set(second).size === second.length &&
        first.every((memberId) => second.includes(memberId));
}

async function updateGroupParticipation(group, userId, shouldJoin) {
    if (!isValidGroupSuggestion(group, userId)) {
        throw new Error("グループ情報を確認できません");
    }

    const groupId = group.id || getGroupScheduleId(group);
    const scheduleRef = doc(getGroupScheduleCollection(), groupId);
    return runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(scheduleRef);
        const existing = snapshot.exists() ? snapshot.data() : null;
        if (
            existing &&
            (
                !areSameGroupMembers(existing.members, group.members) ||
                !isValidGroupSchedule(existing, userId)
            )
        ) {
            throw new Error("グループメンバーが一致しません");
        }
        if (!existing && !shouldJoin) {
            throw new Error("参加希望の登録が見つかりません");
        }

        const joinedMembers = new Set(
            Array.isArray(existing?.joinedMembers)
                ? existing.joinedMembers
                : []
        );
        const allMembersJoined = group.members.every((memberId) =>
            joinedMembers.has(memberId)
        );
        if (!shouldJoin && allMembersJoined) {
            throw new Error("日程調整開始後は参加希望を取り消せません");
        }
        if (shouldJoin) {
            joinedMembers.add(userId);
        } else {
            joinedMembers.delete(userId);
        }

        if (joinedMembers.size === 0) {
            transaction.delete(scheduleRef);
            return null;
        }

        const availability = Array.isArray(existing?.availability)
            ? existing.availability.filter((entry) =>
                entry &&
                entry.userId !== userId &&
                group.members.includes(entry.userId)
            )
            : [];
        const allMembersHaveJoined = group.members.every((memberId) =>
            joinedMembers.has(memberId)
        );
        const meetingSlot = allMembersHaveJoined
            ? getCommonGroupTimeSlot(group.members, availability)
            : null;
        const schedule = {
            id: groupId,
            type: group.type,
            grade: group.grade,
            members: [...group.members].sort(),
            joinedMembers: [...joinedMembers],
            availability,
            meetingSlot
        };
        transaction.set(scheduleRef, {
            type: schedule.type,
            grade: schedule.grade,
            members: schedule.members,
            joinedMembers: schedule.joinedMembers,
            availability: schedule.availability,
            meetingSlot: schedule.meetingSlot
        });
        return schedule;
    });
}

async function saveGroupAvailability(group, userId, slots) {
    if (
        !isValidGroupSuggestion(group, userId) ||
        !Array.isArray(slots) ||
        slots.some((slot) => !GROUP_TIME_SLOTS.includes(slot))
    ) {
        throw new Error("日時登録の内容を確認してください");
    }

    const groupId = group.id || getGroupScheduleId(group);
    const scheduleRef = doc(getGroupScheduleCollection(), groupId);
    return runTransaction(db, async (transaction) => {
        const snapshot = await transaction.get(scheduleRef);
        if (!snapshot.exists()) {
            throw new Error("参加希望の登録が見つかりません");
        }
        const existing = snapshot.data();
        if (
            !areSameGroupMembers(existing.members, group.members) ||
            !isValidGroupSchedule(existing, userId) ||
            existing.meetingSlot ||
            !Array.isArray(existing.joinedMembers) ||
            !group.members.every((memberId) =>
                existing.joinedMembers.includes(memberId)
            )
        ) {
            throw new Error("全員の参加希望がそろっていません");
        }

        const availabilityByMember = new Map(
            (Array.isArray(existing.availability)
                ? existing.availability
                : [])
                .filter((entry) =>
                    entry &&
                    group.members.includes(entry.userId) &&
                    Array.isArray(entry.slots)
                )
                .map((entry) => [
                    entry.userId,
                    {
                        userId: entry.userId,
                        slots: [...new Set(entry.slots.filter((slot) =>
                            GROUP_TIME_SLOTS.includes(slot)
                        ))]
                    }
                ])
        );
        availabilityByMember.set(userId, {
            userId,
            slots: [...new Set(slots)]
        });
        const availability = [...availabilityByMember.values()];
        const meetingSlot = group.members.every((memberId) =>
            availabilityByMember.has(memberId)
        )
            ? getCommonGroupTimeSlot(group.members, availability)
            : null;
        const schedule = {
            id: groupId,
            type: group.type,
            grade: group.grade,
            members: [...group.members].sort(),
            joinedMembers: [...existing.joinedMembers],
            availability,
            meetingSlot
        };
        transaction.set(scheduleRef, {
            type: schedule.type,
            grade: schedule.grade,
            members: schedule.members,
            joinedMembers: schedule.joinedMembers,
            availability: schedule.availability,
            meetingSlot: schedule.meetingSlot
        });
        return schedule;
    });
}

async function refreshGroupSuggestions(userId) {
    const groups = await generateGroups();
    if (auth.currentUser?.uid !== userId) {
        return;
    }
    localStorage.setItem(getGroupSuggestionsCacheKey(userId), JSON.stringify({
        periodKey: getGroupSuggestionPeriodKey(),
        groups
    }));
    await publishSharedGroupSuggestions(groups, userId);
}

function scheduleGroupSuggestionRefresh(userId) {
    if (groupSuggestionRefreshTimer !== null) {
        clearTimeout(groupSuggestionRefreshTimer);
        groupSuggestionRefreshTimer = null;
    }
    if (!userId) {
        return;
    }

    const nextRefresh = new Date();
    nextRefresh.setUTCHours(GROUP_SUGGESTION_REFRESH_UTC_HOUR, 0, 0, 0);
    if (nextRefresh.getTime() <= Date.now()) {
        nextRefresh.setUTCDate(nextRefresh.getUTCDate() + 1);
    }
    groupSuggestionRefreshTimer = setTimeout(async () => {
        try {
            if (auth.currentUser?.uid === userId) {
                await refreshGroupSuggestions(userId);
            }
        } catch (error) {
            if (
                auth.currentUser?.uid === userId &&
                !document.getElementById("groupSuggestionsPage")
                    .classList.contains("hidden")
            ) {
                document.getElementById("groupSuggestionsList").textContent =
                    `候補の更新に失敗しました: ${error.message}`;
            }
        } finally {
            if (
                auth.currentUser?.uid === userId &&
                !document.getElementById("groupSuggestionsPage")
                    .classList.contains("hidden")
            ) {
                sharedGroupSuggestionsById = new Map();
                listenToSharedGroupSuggestions(userId);
            }
            scheduleGroupSuggestionRefresh(auth.currentUser?.uid);
        }
    }, nextRefresh.getTime() - Date.now());
}

async function showGroupSuggestions() {
    const currentUser = auth.currentUser;
    const list = document.getElementById("groupSuggestionsList");
    if (!currentUser) {
        list.textContent = "ログインしてください";
        return;
    }

    groupDetailLoadId++;
    currentGroupDetails = null;
    sharedGroupSuggestionsById = new Map();
    groupSchedulesById = new Map();
    document.getElementById("groupSuggestionsList").classList.remove("hidden");
    document.getElementById("groupDetailPage").classList.add("hidden");
    stopListeningToMessages();
    document.getElementById("userListPage").classList.add("hidden");
    document.getElementById("profileForm").classList.add("hidden");
    document.getElementById("matchListPage").classList.add("hidden");
    document.getElementById("matchProfilePage").classList.add("hidden");
    document.getElementById("chatPage").classList.add("hidden");
    hideModePages();
    document.getElementById("groupSuggestionsPage").classList.remove("hidden");
    document.getElementById("mainNavigation").classList.remove("hidden");
    listenToSharedGroupSuggestions(currentUser.uid);
    scheduleGroupSuggestionRefresh(currentUser.uid);

    try {
        const cachedGroups = readGroupSuggestionsCache(currentUser.uid);
        if (cachedGroups) {
            await publishSharedGroupSuggestions(
                cachedGroups,
                currentUser.uid
            );
            return;
        }
        list.textContent = "グループ候補を作成しています...";
        await refreshGroupSuggestions(currentUser.uid);
    } catch (error) {
        list.textContent = `候補を読み込めませんでした: ${error.message}`;
    }
}

document
    .getElementById("backToGroupSuggestionsBtn")
    .addEventListener("click", () => {
        groupDetailLoadId++;
        currentGroupDetails = null;
        document.getElementById("groupDetailPage").classList.add("hidden");
        document.getElementById("groupSuggestionsList").classList.remove("hidden");
        const currentUser = auth.currentUser;
        if (currentUser) {
            listenToSharedGroupSuggestions(currentUser.uid);
        }
    });

document
    .getElementById("joinGroupBtn")
    .addEventListener("click", async () => {
        const currentUser = auth.currentUser;
        const group = currentGroupDetails;
        if (!currentUser || !group) {
            return;
        }

        const schedule = groupSchedulesById.get(group.id);
        const shouldJoin = !schedule?.joinedMembers.includes(currentUser.uid);
        const button = document.getElementById("joinGroupBtn");
        button.disabled = true;
        try {
            const updatedSchedule = await updateGroupParticipation(
                group,
                currentUser.uid,
                shouldJoin
            );
            if (updatedSchedule) {
                groupSchedulesById.set(group.id, updatedSchedule);
            } else {
                groupSchedulesById.delete(group.id);
            }
            renderSharedGroupSuggestions(
                currentUser.uid,
                document.getElementById("groupSuggestionsList")
            );
        } catch (error) {
            alert(error.message);
        } finally {
            button.disabled = false;
        }
    });

document
    .getElementById("saveGroupAvailabilityBtn")
    .addEventListener("click", async () => {
        const currentUser = auth.currentUser;
        const group = currentGroupDetails;
        if (!currentUser || !group) {
            return;
        }

        const slots = [
            ...document.querySelectorAll(
                'input[name="groupAvailabilitySlot"]:checked'
            )
        ].map((input) => input.value);
        const button = document.getElementById("saveGroupAvailabilityBtn");
        button.disabled = true;
        button.textContent = "登録中...";
        try {
            const schedule = await saveGroupAvailability(
                group,
                currentUser.uid,
                slots
            );
            groupSchedulesById.set(group.id, schedule);
            renderSharedGroupSuggestions(
                currentUser.uid,
                document.getElementById("groupSuggestionsList")
            );
        } catch (error) {
            alert(error.message);
        } finally {
            button.disabled = false;
            if (currentGroupDetails?.id === group.id) {
                renderGroupScheduleControls(currentGroupDetails, currentUser.uid);
            }
        }
    });

function compressProfileImage(file) {
    if (!file.type.startsWith("image/")) {
        return Promise.reject(new Error("画像ファイルを選択してください"));
    }
    if (file.size > MAX_PROFILE_IMAGE_SOURCE_SIZE) {
        return Promise.reject(new Error("画像は20MB以下にしてください"));
    }

    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        const image = new Image();

        reader.onerror = () => reject(new Error("画像を読み込めませんでした"));
        reader.onload = () => {
            image.src = reader.result;
        };
        image.onerror = () => reject(new Error("画像を読み込めませんでした"));
        image.onload = () => {
            try {
                const canvas = document.createElement("canvas");
                const context = canvas.getContext("2d");
                if (!context) {
                    reject(new Error("画像変換に失敗しました"));
                    return;
                }

                canvas.width = PROFILE_IMAGE_SIZE;
                canvas.height = PROFILE_IMAGE_SIZE;
                const cropSize = Math.min(image.width, image.height);
                const sx = (image.width - cropSize) / 2;
                const sy = (image.height - cropSize) / 2;
                context.drawImage(
                    image,
                    sx,
                    sy,
                    cropSize,
                    cropSize,
                    0,
                    0,
                    PROFILE_IMAGE_SIZE,
                    PROFILE_IMAGE_SIZE
                );
                canvas.toBlob(
                    (blob) => {
                        if (!blob) {
                            reject(new Error("画像変換に失敗しました"));
                            return;
                        }
                        resolve(blob);
                    },
                    "image/jpeg",
                    0.85
                );
            } catch (error) {
                reject(error);
            }
        };
        reader.readAsDataURL(file);
    });
}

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

        const imageFile =
            document.getElementById("profileImage").files[0];

        try {

            await refreshModerationWords();
            listenToModerationSettings();
            const nickname = maskInappropriateText(rawNickname);
            const faculty = maskInappropriateText(rawFaculty);
            const department = maskInappropriateText(rawDepartment);
            const bio = maskInappropriateText(rawBio);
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
    stopListeningToGroupSuggestions();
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
    stopListeningToGroupSuggestions();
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
    stopListeningToGroupSuggestions();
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
    stopListeningToGroupSuggestions();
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
    stopListeningToGroupSuggestions();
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
    stopListeningToGroupSuggestions();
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
        moderationWords = [];
        registrationInProgress = false;
        scheduleGroupSuggestionRefresh(null);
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
        scheduleGroupSuggestionRefresh(user.uid);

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
    .addEventListener("click", showGroupSuggestions);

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
    stopListeningToGroupSuggestions();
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
    document.getElementById("matchProfileBio").textContent =
        profile.bio || "";
    document.getElementById("matchModeProfiles").textContent =
        "モードプロフィール情報はありません";
}

async function showGroupMemberProfile(userId) {
    const currentUser = auth.currentUser;
    if (
        !currentUser ||
        !currentGroupDetails?.members.includes(userId)
    ) {
        return;
    }

    const loadId = ++matchProfileLoadId;
    stopListeningToGroupSuggestions();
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
        if (isBlocked || !currentGroupDetails?.members.includes(userId)) {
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
    stopListeningToGroupSuggestions();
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
                listenToSharedGroupSuggestions(currentUser.uid);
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
    stopListeningToGroupSuggestions();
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
