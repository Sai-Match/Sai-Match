import {
    MAX_PROFILE_IMAGE_SOURCE_SIZE,
    MODE_CONFIG,
    PROFILE_IMAGE_SIZE
} from "./app-config.js";

let moderationWords = [];

export function setModerationWords(words) {
    moderationWords = words;
}

export function getModerationWords(snapshot) {
    const words = snapshot.exists() ? snapshot.data()?.ngWords : [];
    return Array.isArray(words)
        ? words.filter((word) => typeof word === "string" && word.trim())
            .map((word) => word.trim())
        : [];
}

export function maskInappropriateText(value) {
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

export function maskUserProfile(profile) {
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

export function formatTags(tags) {
    return Array.isArray(tags)
        ? tags
            .filter((tag) => typeof tag === "string" && tag.trim())
            .map((tag) => `#${tag}`)
            .join(" ")
        : "";
}

export function maskModeProfile(profile, mode) {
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

export function normalizeGrade(grade) {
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

export function compressProfileImage(file) {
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
