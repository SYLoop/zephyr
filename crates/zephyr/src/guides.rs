//! What the practice ladder shows for each built-in coding problem between its nudge and its
//! answer (DESIGN §4.27): two methods to choose from, the pseudocode step by step, and the code
//! with blanks. Original text, in Korean and English, beside `meeting::PROBLEMS`.

/// Text with one bold part: `(before, bold, after)`.
pub type Line = (&'static str, &'static str, &'static str);

/// One way to solve a problem, as short as a glance: its name, its cost and why it fits (or
/// what it costs you).
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Method {
    pub name: &'static str,
    pub cost: &'static str,
    pub why: &'static str,
}

/// A problem's middle rungs in one language. The first method is the one that fits.
#[derive(Clone, Copy)]
pub struct Words {
    pub methods: [Method; 2],
    pub steps: [Line; 5],
}

pub struct Guide {
    pub id: &'static str,
    /// One example, what is given and what it gives, the same in both languages.
    pub example: (&'static str, &'static str),
    /// What is blanked out of the answer for the skeleton: each part is in the code exactly
    /// once, and what is around it stays.
    blanks: &'static [&'static str],
    ko: Words,
    en: Words,
}

const fn method(name: &'static str, cost: &'static str, why: &'static str) -> Method {
    Method { name, cost, why }
}

pub const GUIDES: &[Guide] = &[
    Guide {
        id: "pair",
        example: ("[2, 7, 11], goal 9", "[0, 1]"),
        blanks: &["goal - x in", "seen[goal - x]", "seen[x]"],
        ko: Words {
            methods: [
                method("해시 맵", "한 바퀴, O(n)", "맞는 이유: 정렬 안 된 목록"),
                method(
                    "두 포인터",
                    "O(n log n)",
                    "걸리는 점: 먼저 정렬, 자리가 바뀜",
                ),
            ],
            steps: [
                ("빈 사전 ", "seen", " 만들기"),
                ("목록을 ", "한 바퀴", ", 자리 i와 값 x로 돌기"),
                ("", "goal − x", "가 seen에 있으면 두 자리 돌려주기"),
                ("없으면 ", "x → i", "를 seen에 적기"),
                ("예시를 돌리고, ", "같은 수 두 개", "도 해 보기"),
            ],
        },
        en: Words {
            methods: [
                method("Hash map", "One pass, O(n)", "Fits: unsorted list"),
                method(
                    "Two pointers",
                    "O(n log n)",
                    "Catch: sort first, places move",
                ),
            ],
            steps: [
                ("Make an empty map called ", "seen", ""),
                ("Walk the list ", "once", ", with place i and value x"),
                ("If ", "goal − x", " is in seen, return both places"),
                ("If not, save ", "x → i", " in seen"),
                ("Run the sample, then try ", "two equal numbers", ""),
            ],
        },
    },
    Guide {
        id: "brackets",
        example: ("([])", "true"),
        blanks: &[
            "c in match",
            "not stack or stack.pop() != match[c]",
            "stack.append(c)",
            "not stack\n",
        ],
        ko: Words {
            methods: [
                method(
                    "스택",
                    "한 바퀴, O(n)",
                    "맞는 이유: 나중에 연 것이 먼저 닫힘",
                ),
                method("개수 세기", "한 바퀴, O(n)", "걸리는 점: ([)]를 맞다고 함"),
            ],
            steps: [
                ("닫는 괄호마다 ", "여는 짝", "을 적은 사전 만들기"),
                ("", "빈 스택", "을 두고 s를 한 바퀴 돌기"),
                ("여는 괄호면 스택에 ", "쌓기", ""),
                ("닫는 괄호면 ", "꺼내서", " 짝이 아니면 false"),
                ("끝에 스택이 ", "비어 있으면", " true"),
            ],
        },
        en: Words {
            methods: [
                method("Stack", "One pass, O(n)", "Fits: last opened closes first"),
                method("Counting", "One pass, O(n)", "Catch: says ([)] is fine"),
            ],
            steps: [
                ("Map each closing bracket to its ", "opening one", ""),
                ("Start an ", "empty stack", " and walk s once"),
                ("An opening bracket: ", "push", " it"),
                (
                    "A closing one: ",
                    "pop",
                    ", and return false if it is no match",
                ),
                ("At the end, true only if the stack is ", "empty", ""),
            ],
        },
    },
    Guide {
        id: "window",
        example: ("abcabcbb", "3"),
        blanks: &["last.get(c, -1) >= left", "last[c] + 1", "right - left + 1"],
        ko: Words {
            methods: [
                method("슬라이딩 윈도", "한 바퀴, O(n)", "맞는 이유: 이어진 구간"),
                method("모든 구간 보기", "O(n²)", "걸리는 점: 10만 글자에는 느림"),
            ],
            steps: [
                ("글자마다 ", "마지막 자리", "를 적을 사전, left = 0"),
                ("", "right", "를 한 글자씩 옮기기"),
                ("구간 안에서 본 글자면 left를 ", "그 자리 다음", "으로"),
                ("새 자리를 적고 ", "가장 긴", " 길이 남기기"),
                ("빈 문자열과 ", "\"abba\"", "로 확인하기"),
            ],
        },
        en: Words {
            methods: [
                method(
                    "Sliding window",
                    "One pass, O(n)",
                    "Fits: an unbroken stretch",
                ),
                method(
                    "Every stretch",
                    "O(n²)",
                    "Catch: slow at 100,000 characters",
                ),
            ],
            steps: [
                ("Keep each character's ", "last place", ", and left = 0"),
                ("Move ", "right", " along s, one character at a time"),
                ("Seen inside the stretch? Move left ", "just past it", ""),
                ("Save the new place and keep the ", "longest", " length"),
                ("Try an empty string, then ", "\"abba\"", ""),
            ],
        },
    },
    Guide {
        id: "rooms",
        example: ("[0, 30], [5, 10], [15, 20]", "2"),
        blanks: &[
            "ends and ends[0] <= start",
            "heapq.heapreplace(ends, end)",
            "len(ends)",
        ],
        ko: Words {
            methods: [
                method(
                    "정렬과 최소 힙",
                    "O(n log n)",
                    "맞는 이유: 먼저 비는 방이 바로 보임",
                ),
                method("시작마다 세기", "O(n²)", "걸리는 점: 맞지만 긴 목록에 느림"),
            ],
            steps: [
                ("회의를 ", "시작 시각", " 순으로 정렬하기"),
                ("방마다 ", "끝나는 시각", "을 최소 힙에 두기"),
                ("가장 이른 끝 ≤ 이번 시작이면 그 방 ", "다시 쓰기", ""),
                ("아니면 새 방을 힙에 ", "더하기", ""),
                ("답은 ", "힙의 크기", ""),
            ],
        },
        en: Words {
            methods: [
                method(
                    "Sort + min-heap",
                    "O(n log n)",
                    "Fits: shows which room frees first",
                ),
                method(
                    "Count at each start",
                    "O(n²)",
                    "Catch: right, but slow on long lists",
                ),
            ],
            steps: [
                ("Sort the meetings by ", "start time", ""),
                ("Keep a min-heap of ", "end times", ", one per room"),
                ("Earliest end ≤ this start? ", "Reuse", " that room"),
                ("If not, ", "add", " a room to the heap"),
                ("The answer is the ", "size of the heap", ""),
            ],
        },
    },
];

/// The guide of built-in problem `id`: every one has its own (tested).
pub fn guide(id: &str) -> &'static Guide {
    (GUIDES.iter())
        .find(|g| g.id == id)
        .expect("every problem has a guide")
}

/// What stands for a missing part.
pub const BLANK: &str = "____";

impl Guide {
    pub fn words(&self, en: bool) -> Words {
        match en {
            true => self.en,
            false => self.ko,
        }
    }

    /// `code` with its blanks.
    pub fn skeleton(&self, code: &str) -> String {
        self.blanks.iter().fold(code.to_string(), |code, part| {
            // What a blank must not swallow: the `in` of a test, the end of a line.
            let kept = [" in", "\n"].into_iter().find(|k| part.ends_with(k));
            code.replacen(part, &format!("{BLANK}{}", kept.unwrap_or("")), 1)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::meeting::PROBLEMS;

    #[test]
    fn every_problem_has_a_guide_whose_skeleton_is_its_answer_with_blanks() {
        assert_eq!(GUIDES.len(), PROBLEMS.len());
        for p in PROBLEMS {
            let g = guide(p.id);
            for part in g.blanks {
                assert_eq!(p.code.matches(part).count(), 1, "{}: {part:?}", p.id);
            }
            let bare = g.skeleton(p.code);
            assert_eq!(bare.matches(BLANK).count(), g.blanks.len(), "{bare}");
            assert_eq!(bare.lines().count(), p.code.lines().count(), "{bare}");
            assert!(bare.lines().all(|l| !l.contains("goal - x")), "{bare}");
        }
        assert_eq!(
            guide("pair").skeleton(crate::meeting::problem("pair").unwrap().code),
            "def pair(nums, goal):\n    seen = {}\n    for i, x in enumerate(nums):\n        \
             if ____ in seen:\n            return [____, i]\n        ____ = i\n"
        );
    }

    /// A step is read at a glance: 21 pt, two lines of the HUD's 380 pt.
    #[test]
    fn a_step_and_a_method_fit_a_glance() {
        for g in GUIDES {
            for (en, max) in [(true, 62), (false, 40)] {
                let w = g.words(en);
                for (pre, kw, post) in w.steps {
                    let n = [pre, kw, post].concat().chars().count();
                    assert!(!kw.is_empty() && n <= max, "{} {n}: {pre}{kw}{post}", g.id);
                }
                for m in w.methods {
                    for part in [m.name, m.cost, m.why] {
                        assert!(!part.is_empty() && part.chars().count() <= 36, "{part}");
                    }
                }
            }
        }
    }
}
