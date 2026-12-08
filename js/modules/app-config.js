export const MAX_MESSAGES_PER_USER = 5;
export const MATCHES_PER_PAGE = 5;
export const PROFILE_IMAGE_SIZE = 512;
export const MAX_PROFILE_IMAGE_SOURCE_SIZE = 20 * 1024 * 1024;
export const GROUP_SUGGESTION_MODES = ["relationship", "hobby", "exchange"];
export const MAX_GROUP_SUGGESTIONS = 12;
export const GROUP_SUGGESTION_REFRESH_UTC_HOUR = 15;
export const JAPAN_TIMEZONE_OFFSET_HOURS = 9;
export const GROUP_SUGGESTION_CACHE_PREFIX = "groupSuggestions:";
export const GROUP_WEEKDAYS = [
    { key: "mon", label: "月曜日" },
    { key: "tue", label: "火曜日" },
    { key: "wed", label: "水曜日" },
    { key: "thu", label: "木曜日" },
    { key: "fri", label: "金曜日" }
];

export const GROUP_TIME_SLOTS = GROUP_WEEKDAYS.flatMap(({ key }) => [
    ...[1, 2, 3, 4, 5].map((period) => `${key}_${period}`),
    `${key}_after`
]);
export const GENDER_LABELS = {
    male: "男性",
    female: "女性",
    other: "その他",
    no_answer: "回答しない"
};
export const MODE_CONFIG = {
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
