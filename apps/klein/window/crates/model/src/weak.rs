//! Facts kept beside a shared value for as long as it lives, as a JavaScript `WeakMap` keeps them.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError, Weak};

pub struct WeakMap<K, V> {
    entries: Mutex<Entries<K, V>>,
}

struct Entries<K, V> {
    // A weak pointer keeps the address from being used again, so the address is a sound key.
    by_address: HashMap<usize, (Weak<K>, V)>,
    sweep_at: usize,
}

impl<K, V: Clone> WeakMap<K, V> {
    pub fn new() -> Self {
        Self {
            entries: Mutex::new(Entries {
                by_address: HashMap::new(),
                sweep_at: 1_024,
            }),
        }
    }

    pub fn get(&self, key: &Arc<K>) -> Option<V> {
        let entries = self.entries.lock().unwrap_or_else(PoisonError::into_inner);
        entries
            .by_address
            .get(&(Arc::as_ptr(key) as usize))
            .map(|(_, value)| value.clone())
    }

    pub fn set(&self, key: &Arc<K>, value: V) {
        let mut entries = self.entries.lock().unwrap_or_else(PoisonError::into_inner);
        if entries.by_address.len() >= entries.sweep_at {
            entries
                .by_address
                .retain(|_, (key, _)| key.strong_count() > 0);
            entries.sweep_at = (entries.by_address.len() * 2).max(1_024);
        }
        entries
            .by_address
            .insert(Arc::as_ptr(key) as usize, (Arc::downgrade(key), value));
    }
}

impl<K, V: Clone> Default for WeakMap<K, V> {
    fn default() -> Self {
        Self::new()
    }
}

impl<K, V> std::fmt::Debug for WeakMap<K, V> {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.write_str("WeakMap")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn forgets_what_is_gone() {
        let map = WeakMap::new();
        let kept = Arc::new(0);
        map.set(&kept, 0);
        for value in 1..3_000 {
            map.set(&Arc::new(value), value);
        }
        assert_eq!(map.get(&kept), Some(0));
        assert!(map.entries.lock().unwrap().by_address.len() <= 1_025);
    }
}
