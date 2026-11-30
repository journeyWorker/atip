//! The I-Regexp (RFC 9485) syntax of a domain `pattern` with the restrictions of Annex V2.

/// A problem in the pattern, with the offset it was found at.
struct Bad(String);

type Parsed = Result<(), Bad>;

struct Parser {
    chars: Vec<char>,
    at: usize,
}

/// The characters that follow a backslash in I-Regexp.
const SINGLE_ESCAPES: [char; 17] = [
    '(', ')', '*', '+', '-', '.', '?', '[', '\\', ']', '^', 'n', 'r', 't', '{', '|', '}',
];

/// A general category: one of the seven classes with an optional second letter of its own.
fn is_category(name: &str) -> bool {
    let mut letters = name.chars();
    let Some(class) = letters.next() else {
        return false;
    };
    let second: &[char] = match class {
        'L' => &['l', 'm', 'o', 't', 'u'],
        'M' => &['c', 'e', 'n'],
        'N' => &['d', 'l', 'o'],
        'P' => &['c', 'd', 'e', 'f', 'i', 'o', 's'],
        'Z' => &['l', 'p', 's'],
        'S' => &['c', 'k', 'm', 'o'],
        'C' => &['c', 'f', 'n', 'o'],
        _ => return false,
    };
    match (letters.next(), letters.next()) {
        (None, _) => true,
        (Some(letter), None) => second.contains(&letter),
        _ => false,
    }
}

impl Parser {
    fn char(&self, offset: usize) -> Option<char> {
        self.chars.get(self.at + offset).copied()
    }

    fn fail(&self, what: &str) -> Bad {
        Bad(format!("{what} at offset {}", self.at))
    }

    fn category_ahead(&self) -> bool {
        self.char(0) == Some('\\') && matches!(self.char(1), Some('p' | 'P'))
    }

    fn escape(&mut self, in_class: bool) -> Parsed {
        if self.category_ahead() {
            if self.char(2) != Some('{') {
                return Err(self.fail("\\p without {"));
            }
            let Some(end) = self.chars[self.at + 3..].iter().position(|&c| c == '}') else {
                return Err(self.fail("unclosed \\p{"));
            };
            let name: String = self.chars[self.at + 3..self.at + 3 + end].iter().collect();
            if name != "White_Space" && !is_category(&name) {
                return Err(self.fail(&format!("unknown category {name}")));
            }
            self.at += 3 + end + 1;
            return Ok(());
        }
        let next = self.char(1);
        let Some(c) = next.filter(|c| SINGLE_ESCAPES.contains(c)) else {
            return Err(self.fail(&format!(
                "escape \\{} is not I-Regexp",
                next.map_or_else(String::new, String::from)
            )));
        };
        if c == '-' && !in_class {
            return Err(self.fail("\\- outside a character class"));
        }
        self.at += 2;
        Ok(())
    }

    fn class_char(&mut self) -> Result<bool, Bad> {
        match self.char(0) {
            Some('\\') => {
                self.escape(true)?;
                Ok(true)
            }
            None | Some('-' | '[' | ']') => Ok(false),
            Some(c) => {
                if matches!(c, '&' | '~') && self.char(1) == Some(c) {
                    return Err(self.fail(&format!(
                        "{c}{c} in a character class (a set operation in Rust)"
                    )));
                }
                self.at += 1;
                Ok(true)
            }
        }
    }

    fn char_class(&mut self) -> Parsed {
        self.at += 1;
        if self.char(0) == Some('^') {
            self.at += 1;
        }
        let mut items = 0;
        if self.char(0) == Some('-') {
            self.at += 1;
            items += 1;
        }
        while self.char(0) != Some(']') {
            if self.char(0).is_none() {
                return Err(self.fail("unclosed ["));
            }
            if self.category_ahead() {
                self.escape(true)?;
            } else if self.char(0) == Some('-') && self.char(1) == Some(']') {
                self.at += 1;
            } else {
                if !self.class_char()? {
                    let c = self.char(0).map_or_else(String::new, String::from);
                    return Err(self.fail(&format!("{c} in a character class")));
                }
                if self.char(0) == Some('-') && self.char(1) != Some(']') {
                    self.at += 1;
                    if self.category_ahead() || !self.class_char()? {
                        return Err(self.fail("bad range"));
                    }
                }
            }
            items += 1;
        }
        if items == 0 {
            return Err(self.fail("empty character class"));
        }
        self.at += 1;
        Ok(())
    }

    fn digits(&mut self) -> Parsed {
        if !self.char(0).is_some_and(|c| c.is_ascii_digit()) {
            return Err(self.fail("quantifier without digits"));
        }
        while self.char(0).is_some_and(|c| c.is_ascii_digit()) {
            self.at += 1;
        }
        Ok(())
    }

    fn quantifier(&mut self) -> Parsed {
        match self.char(0) {
            Some('*' | '+' | '?') => self.at += 1,
            Some('{') => {
                self.at += 1;
                self.digits()?;
                if self.char(0) == Some(',') {
                    self.at += 1;
                    if self.char(0).is_some_and(|c| c.is_ascii_digit()) {
                        self.digits()?;
                    }
                }
                if self.char(0) != Some('}') {
                    return Err(self.fail("unclosed {"));
                }
                self.at += 1;
            }
            _ => {}
        }
        Ok(())
    }

    fn alternatives(&mut self, depth: usize) -> Parsed {
        self.branch(depth)?;
        while self.char(0) == Some('|') {
            if depth == 0 {
                return Err(self.fail("| outside parentheses"));
            }
            self.at += 1;
            self.branch(depth)?;
        }
        Ok(())
    }

    fn branch(&mut self, depth: usize) -> Parsed {
        while let Some(c) = self.char(0).filter(|c| !matches!(c, '|' | ')')) {
            match c {
                '(' => {
                    self.at += 1;
                    self.alternatives(depth + 1)?;
                    if self.char(0) != Some(')') {
                        return Err(self.fail("unclosed ("));
                    }
                    self.at += 1;
                }
                '[' => self.char_class()?,
                '\\' => self.escape(false)?,
                '.' => return Err(self.fail(". outside a character class")),
                '^' | '$' => return Err(self.fail(&format!("{c} outside a character class"))),
                '*' | '+' | '?' | '{' | '}' | ']' => {
                    return Err(self.fail(&format!("{c} without an atom")));
                }
                _ => self.at += 1,
            }
            self.quantifier()?;
        }
        Ok(())
    }
}

/// The first problem of `body`, the body of a domain pattern (without its `^` and `$`) read as I-Regexp with the
/// restrictions of Annex V2: no `|` outside parentheses, no `.`, `^` or `$` outside a character class, no `\-` outside
/// one, no `&&` or `~~` inside one; besides the general categories, the one binary property `White_Space`.
pub(crate) fn iregexp_problem(body: &str) -> Option<String> {
    let mut parser = Parser {
        chars: body.chars().collect(),
        at: 0,
    };
    let parsed = parser.alternatives(0).and_then(|()| match parser.char(0) {
        Some(c) => Err(parser.fail(&format!("unmatched {c}"))),
        None => Ok(()),
    });
    parsed.err().map(|Bad(problem)| problem)
}

#[cfg(test)]
mod tests {
    use super::iregexp_problem;

    #[test]
    fn a_pattern_in_the_i_regexp_form_is_accepted() {
        for body in [
            r"[a-z][a-z0-9-]*",
            r"\P{White_Space}+",
            r"(ab|cd){1,3}",
            r"[^\p{Zs}\n]+",
        ] {
            assert_eq!(iregexp_problem(body), None, "{body}");
        }
    }

    #[test]
    fn what_i_regexp_leaves_out_is_refused() {
        for (body, why) in [
            (r"a|b", "| outside parentheses"),
            (r"a.b", ". outside a character class"),
            (r"\d", "escape \\d is not I-Regexp"),
            (r"[a&&b]", "&& in a character class"),
            (r"\p{Foo}", "unknown category Foo"),
            (r"a-\-", "\\- outside a character class"),
        ] {
            let problem = iregexp_problem(body).unwrap_or_default();
            assert!(problem.contains(why), "{body}: {problem}");
        }
    }
}
