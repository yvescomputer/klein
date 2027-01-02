//! `shared/pair-code.ts`: the short code that pairs two computers. It carries the address, in Crockford's base 32, and a
//! check, so a mistyped one is told apart without asking anyone.

const ALPHABET: &[u8; 32] = b"0123456789ABCDEFGHJKMNPQRSTVWXYZ";

fn digit(char: char) -> Option<u64> {
    let char = match char {
        'O' => '0',
        'I' | 'L' => '1',
        other => other,
    };
    ALPHABET.iter().position(|known| char::from(*known) == char).map(|at| at as u64)
}

/// The remainder of `value` over a polynomial, which has one bit more than the check.
fn crc(value: u64, bits: u32, polynomial: u32) -> u64 {
    let width = polynomial.ilog2();
    let (top, mut rest) = (1 << width, 0u32);
    let bits = (0..bits).rev().map(|at| (value >> at) as u32 & 1);
    for bit in bits.chain(std::iter::repeat_n(0, width as usize)) {
        rest = rest << 1 | bit;
        if rest & top != 0 {
            rest ^= polynomial;
        }
    }
    u64::from(rest)
}

/// In groups, as it is shown, while it is typed.
pub fn format_pair_code(raw: &str) -> String {
    let clean: String = raw.chars().flat_map(char::to_uppercase).filter(|char| matches!(char, '0'..='9' | 'A'..='Z')).collect();
    let part = |from: usize, to: usize| &clean[from.min(clean.len())..to.min(clean.len())];
    match clean.len() {
        0..=5 => clean,
        6..=10 => format!("{}-{}", part(0, 5), part(5, 10)),
        _ => format!("{}-{}-{}", part(0, 5), part(5, 9), part(9, 13)),
    }
}

/// A whole code that checks out, the way the other computer wrote it.
pub fn decode_pair_code(input: &str) -> Option<String> {
    let trimmed = crate::js::re!(r"(?i)^klein[-:\s]+").replace(crate::js::trim(input), "");
    let clean: Vec<char> = trimmed.chars().flat_map(char::to_uppercase).filter(|char| *char != '-' && !crate::js::is_space(*char)).collect();
    if !matches!(clean.len(), 10 | 13) {
        return None;
    }
    let full = clean.iter().try_fold(0u128, |all, char| Some(all << 5 | u128::from(digit(*char)?)))?;
    // The short form is for the usual port; the long one names its own, and has its first bit set.
    let (check, polynomial, bits, long) = if clean.len() == 10 { (4, 0x13, 46, 0) } else { (5, 0x25, 60, 1) };
    let payload = (full >> check) as u64;
    if payload >> (bits - 1) & 1 != long || u128::from(crc(payload, bits, polynomial)) != full & ((1 << check) - 1) {
        return None;
    }
    if long == 1 && payload >> 21 & 0xffff == 0 {
        return None;
    }
    let canonical: String = (0..clean.len()).rev().map(|at| char::from(ALPHABET[(full >> (at * 5) & 31) as usize])).collect();
    Some(format_pair_code(&canonical))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_what_is_typed() {
        for (raw, want) in [("", ""), ("7k3", "7K3"), ("7k3qm9", "7K3QM-9"), ("7k3qm-9txw2", "7K3QM-9TXW2"), ("abcde fghj klmnp", "ABCDE-FGHJ-KLMN")] {
            assert_eq!(format_pair_code(raw), want);
        }
    }

    /// The codes are ones the TypeScript takes.
    #[test]
    fn tells_a_whole_code_from_a_mistyped_one() {
        assert_eq!(decode_pair_code("klein: 7k3qm-9txwd").as_deref(), Some("7K3QM-9TXWD"));
        assert_eq!(decode_pair_code("OLOOKHERE3").as_deref(), Some("0100K-HERE3"));
        assert_eq!(decode_pair_code("G20M8CHVQ1AB7").as_deref(), Some("G20M8-CHVQ-1AB7"));
        assert_eq!(decode_pair_code("G20M8CHVQ1AB8"), None);
        assert_eq!(decode_pair_code("7K3QM"), None);
        assert_eq!(decode_pair_code("7K3QM-9TXU2"), None);
    }
}
