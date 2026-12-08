import {
    collection,
    doc,
    getDoc,
    getDocs,
    onSnapshot,
    query,
    runTransaction,
    setDoc,
    where
} from "https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js";
import { auth, db } from "../firebase/client.js";
import {
    GROUP_SUGGESTION_CACHE_PREFIX,
    GROUP_SUGGESTION_MODES,
    GROUP_SUGGESTION_REFRESH_UTC_HOUR,
    GROUP_TIME_SLOTS,
    GROUP_WEEKDAYS,
    MAX_GROUP_SUGGESTIONS,
    JAPAN_TIMEZONE_OFFSET_HOURS
} from "./app-config.js";
import { maskUserProfile, normalizeGrade } from "./profile-utils.js";

export function createGroupSuggestions({
    stopListeningToMessages,
    hideModePages,
    showGroupMemberProfile
}) {
    let unsubscribeGroupSuggestions = null;
    let unsubscribeGroupSchedules = null;
    let groupSuggestionRefreshTimer = null;
    let groupSuggestionRenderId = 0;
    let groupSuggestionsListenerId = 0;
    let groupDetailLoadId = 0;
    let currentGroupDetails = null;
    let sharedGroupSuggestionsById = new Map();
    let groupSchedulesById = new Map();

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

    return {
        listenToSharedGroupSuggestions,
        scheduleGroupSuggestionRefresh,
        showGroupSuggestions,
        stopListeningToGroupSuggestions,
        isCurrentGroupMember(userId) {
            return Boolean(currentGroupDetails?.members.includes(userId));
        }
    };
}
