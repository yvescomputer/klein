//! A chat's timeline as the window holds it: items that don't change once made, so an unchanged row is the same
//! pointer from one state to the next, as an unchanged object was in the React window.

use klein_wire as wire;
use klein_wire::{
    RunStatus, TimelineItemSubagentAgentKind, TimelineItemSubagentChat, TimelineItemSubagentState,
    TimelineItemSubagentUsage, WorkflowInfo, WorkflowPost,
};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use std::ops::Deref;
use std::sync::{Arc, OnceLock, Weak};

use crate::last_result::LastResult;
use crate::saved_rows::Place;
use crate::timeline::TimelineMeta;

pub type UserItem = wire::TimelineItemUser;
pub type SteerItem = wire::TimelineItemSteer;
pub type AssistantItem = wire::TimelineItemAssistant;
pub type ReasoningItem = wire::TimelineItemReasoning;
pub type ToolItem = wire::TimelineItemTool;
pub type PlanItem = wire::TimelineItemPlan;
pub type PermissionItem = wire::TimelineItemPermission;
pub type NoticeItem = wire::TimelineItemNotice;
pub type ChangesItem = wire::TimelineItemChanges;

/// An agent, a background command, a workflow or a Klein thread the chat started.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind", rename = "subagent")]
pub struct SubagentItem {
    pub id: String,
    pub sub_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<String>,
    pub native: bool,
    /// Runs in the background: the turn ending doesn't stop it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub background: Option<bool>,
    /// Was still running when its turn ended, so it reports back after the reply.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outlived_turn: Option<bool>,
    /// A background shell command, a workflow, or a Klein thread (a chat of its own) rather than an agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_kind: Option<TimelineItemSubagentAgentKind>,
    /// Set for a run of many agents, whose agents are in `items`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workflow: Option<WorkflowInfo>,
    /// An agent of such a run: which of the run's phases it is in, from zero.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub phase: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// While `status` is running: it hasn't begun, or sleeps until another agent needs it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<TimelineItemSubagentState>,
    /// As the provider counts them, which can be ahead of `items`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<TimelineItemSubagentUsage>,
    /// What the agents of a run posted to each other.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub posts: Option<Vec<WorkflowPost>>,
    /// A Klein thread's chat, which its card opens.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat: Option<TimelineItemSubagentChat>,
    pub status: RunStatus,
    pub started_at: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended_at: Option<f64>,
    /// The subagent's own activity, folded from events scoped to it.
    pub items: Timeline,
    /// The subagent's final report, when the protocol delivered one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub summary: Option<String>,
}

/// An item of a kind Klein knows that doesn't read as one: kept as it came, so a save doesn't lose it, and not drawn.
#[derive(Debug, Clone, PartialEq)]
pub struct OtherItem {
    pub id: String,
    pub value: Value,
}

#[derive(Debug, Clone, PartialEq)]
pub enum TimelineItem {
    User(UserItem),
    /// A queued prompt steered into the running turn: it heads the rest of that turn.
    Steer(SteerItem),
    Assistant(AssistantItem),
    Reasoning(ReasoningItem),
    Tool(ToolItem),
    Subagent(SubagentItem),
    Plan(PlanItem),
    Permission(PermissionItem),
    Notice(NoticeItem),
    /// What a turn did to the files, shown under its reply.
    Changes(ChangesItem),
    Other(OtherItem),
}

/// An item in a timeline. `Arc::ptr_eq` tells whether it is the very same one.
pub type Item = Arc<TimelineItem>;

/// What can stand in a timeline: an item, shared already or not, or what one of its kinds holds.
pub trait IntoItem {
    fn into_item(self) -> Item;
}

impl IntoItem for Item {
    fn into_item(self) -> Item {
        self
    }
}

impl IntoItem for TimelineItem {
    fn into_item(self) -> Item {
        Arc::new(self)
    }
}

pub fn item(shape: impl IntoItem) -> Item {
    shape.into_item()
}

macro_rules! kinds {
    ($($variant:ident, $shape:ty, $read:ident;)+) => {
        $(impl From<$shape> for TimelineItem {
            fn from(shape: $shape) -> Self {
                Self::$variant(shape)
            }
        }
        impl IntoItem for $shape {
            fn into_item(self) -> Item {
                Arc::new(TimelineItem::$variant(self))
            }
        })+
        impl TimelineItem {
            pub fn id(&self) -> &str {
                match self {
                    $(Self::$variant(shape) => &shape.id,)+
                }
            }

            pub fn set_id(&mut self, id: String) {
                match self {
                    $(Self::$variant(shape) => shape.id = id,)+
                }
            }

            $(pub fn $read(&self) -> Option<&$shape> {
                match self {
                    Self::$variant(shape) => Some(shape),
                    _ => None,
                }
            })+
        }
    };
}

kinds! {
    User, UserItem, user;
    Steer, SteerItem, steer;
    Assistant, AssistantItem, assistant;
    Reasoning, ReasoningItem, reasoning;
    Tool, ToolItem, tool;
    Subagent, SubagentItem, subagent;
    Plan, PlanItem, plan;
    Permission, PermissionItem, permission;
    Notice, NoticeItem, notice;
    Changes, ChangesItem, changes;
    Other, OtherItem, other;
}

/// What each kind can't be read without, and what stands in for it. A timeline saved by another version may lack one,
/// and JSON leaves out a tool's input where TypeScript had `undefined`.
fn needed(kind: &str) -> Option<&'static [(&'static str, Stand)]> {
    use Stand::*;
    Some(match kind {
        "user" => &[("text", Text)],
        "steer" => &[("text", Text), ("at", Zero)],
        "assistant" | "reasoning" => &[("text", Text), ("streaming", No)],
        "tool" => &[
            ("toolId", Text),
            ("name", Text),
            ("toolKind", Text),
            ("input", Null),
            ("output", Text),
            ("status", Text),
        ],
        "subagent" => &[
            ("subId", Text),
            ("native", No),
            ("status", Text),
            ("startedAt", Zero),
            ("items", List),
        ],
        "plan" => &[("steps", List)],
        "permission" => &[],
        "notice" => &[("level", Text), ("message", Text)],
        "changes" => &[
            ("turnId", Text),
            ("files", List),
            ("source", Text),
            ("restorable", No),
        ],
        _ => return None,
    })
}

#[derive(Clone, Copy)]
enum Stand {
    Text,
    No,
    Zero,
    List,
    Null,
}

impl Stand {
    fn value(self) -> Value {
        match self {
            Self::Text => "".into(),
            Self::No => false.into(),
            Self::Zero => 0.into(),
            Self::List => Value::Array(Vec::new()),
            Self::Null => Value::Null,
        }
    }
}

impl TimelineItem {
    /// An item as it was saved or sent; `None` for a kind Klein doesn't know.
    pub fn read(value: &Value) -> Option<Self> {
        let object = value.as_object()?;
        let needs = needed(object.get("kind")?.as_str()?)?;
        let mut whole = object.clone();
        for (name, stand) in needs {
            if !whole.contains_key(*name) {
                whole.insert((*name).to_owned(), stand.value());
            }
        }
        if !whole.get("id").is_some_and(Value::is_string) {
            whole.insert("id".to_owned(), "".into());
        }
        Self::parse(Value::Object(whole)).or_else(|| {
            let id = object
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            Some(Self::Other(OtherItem {
                id,
                value: value.clone(),
            }))
        })
    }

    fn parse(value: Value) -> Option<Self> {
        fn of<T: for<'de> Deserialize<'de> + Into<TimelineItem>>(
            value: Value,
        ) -> Option<TimelineItem> {
            T::deserialize(value).ok().map(Into::into)
        }
        match value.get("kind")?.as_str()? {
            "user" => of::<UserItem>(value),
            "steer" => of::<SteerItem>(value),
            "assistant" => of::<AssistantItem>(value),
            "reasoning" => of::<ReasoningItem>(value),
            "tool" => of::<ToolItem>(value),
            "subagent" => of::<SubagentItem>(value),
            "plan" => of::<PlanItem>(value),
            "permission" => of::<PermissionItem>(value),
            "notice" => of::<NoticeItem>(value),
            "changes" => of::<ChangesItem>(value),
            _ => None,
        }
    }

    pub fn kind(&self) -> &'static str {
        match self {
            Self::User(_) => "user",
            Self::Steer(_) => "steer",
            Self::Assistant(_) => "assistant",
            Self::Reasoning(_) => "reasoning",
            Self::Tool(_) => "tool",
            Self::Subagent(_) => "subagent",
            Self::Plan(_) => "plan",
            Self::Permission(_) => "permission",
            Self::Notice(_) => "notice",
            Self::Changes(_) => "changes",
            Self::Other(_) => "other",
        }
    }

    /// As it is saved and sent: numbers without a fraction are whole, as JavaScript writes them.
    pub fn to_value(&self) -> Value {
        to_value(self)
    }
}

/// Plain data as JSON, its whole numbers written without a fraction.
pub fn to_value<T: Serialize + ?Sized>(value: &T) -> Value {
    fn whole(value: &mut Value) {
        match value {
            Value::Number(number) if number.is_f64() => {
                let float = number.as_f64().unwrap_or_default();
                if float.fract() == 0.0 && float.abs() <= 9_007_199_254_740_991.0 {
                    *value = (float as i64).into();
                }
            }
            Value::Array(entries) => entries.iter_mut().for_each(whole),
            Value::Object(entries) => entries.values_mut().for_each(whole),
            _ => {}
        }
    }
    let mut value = serde_json::to_value(value).expect("plain data has a JSON form");
    whole(&mut value);
    value
}

impl Serialize for TimelineItem {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::User(shape) => shape.serialize(serializer),
            Self::Steer(shape) => shape.serialize(serializer),
            Self::Assistant(shape) => shape.serialize(serializer),
            Self::Reasoning(shape) => shape.serialize(serializer),
            Self::Tool(shape) => shape.serialize(serializer),
            Self::Subagent(shape) => shape.serialize(serializer),
            Self::Plan(shape) => shape.serialize(serializer),
            Self::Permission(shape) => shape.serialize(serializer),
            Self::Notice(shape) => shape.serialize(serializer),
            Self::Changes(shape) => shape.serialize(serializer),
            Self::Other(shape) => shape.value.serialize(serializer),
        }
    }
}

/// The steps before this state of a timeline that are still told apart, as far back as the React window went.
const MOST_STEPS: usize = 12;

/// A chat's items at one moment. Cloning it is cheap, and `same` tells whether two are the very same state.
#[derive(Clone)]
pub struct Timeline(Arc<Inner>);

#[derive(Default)]
pub(crate) struct Inner {
    items: Vec<Item>,
    /// The states this one came from, and how many items at the start each surely shares with it.
    before: Vec<(Weak<Inner>, usize)>,
    pub(crate) meta: OnceLock<Arc<TimelineMeta>>,
    pub(crate) last_result: OnceLock<LastResult>,
    pub(crate) last_result_label: OnceLock<Option<String>>,
    /// Where it was loaded from, for one that came without items.
    pub(crate) place: OnceLock<Place>,
}

impl Timeline {
    pub fn new(items: Vec<Item>) -> Self {
        Self(Arc::new(Inner {
            items,
            ..Inner::default()
        }))
    }

    /// Items as they were sent, ids and all. Kinds Klein doesn't know are left out.
    pub fn read<'a>(values: impl IntoIterator<Item = &'a Value>) -> Self {
        Self::new(
            values
                .into_iter()
                .filter_map(TimelineItem::read)
                .map(Arc::new)
                .collect(),
        )
    }

    pub fn to_values(&self) -> Vec<Value> {
        self.iter().map(|item| item.to_value()).collect()
    }

    /// The very same state, as `===` has it.
    pub fn same(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }

    pub(crate) fn inner(&self) -> &Inner {
        &self.0
    }

    /// The next state, which shares at least the first `from` items with this one.
    pub(crate) fn next(&self, items: Vec<Item>, from: usize) -> Self {
        let mut before = Vec::with_capacity((self.0.before.len() + 1).min(MOST_STEPS));
        before.push((Arc::downgrade(&self.0), from));
        before.extend(
            self.0
                .before
                .iter()
                .take(MOST_STEPS - 1)
                .map(|(state, at)| (state.clone(), from.min(*at))),
        );
        Self(Arc::new(Inner {
            items,
            before,
            ..Inner::default()
        }))
    }

    pub(crate) fn with_meta(self, meta: Option<Arc<TimelineMeta>>) -> Self {
        if let Some(meta) = meta {
            let _ = self.0.meta.set(meta);
        }
        self
    }

    /// The first place where this state may differ from `earlier`, when it came from it in a few steps; `None` means
    /// they have to be compared.
    pub fn first_change_since(&self, earlier: &Self) -> Option<usize> {
        if self.same(earlier) {
            return Some(self.len());
        }
        let known = self
            .0
            .before
            .iter()
            .find(|(state, _)| std::ptr::eq(state.as_ptr(), Arc::as_ptr(&earlier.0)));
        known.map(|(_, at)| *at)
    }

    /// With one item replaced.
    pub fn with(&self, index: usize, item: impl IntoItem) -> Self {
        let mut items = self.0.items.clone();
        items[index] = item.into_item();
        Self::new(items)
    }

    /// With one more item at the end.
    pub fn with_last(&self, item: impl IntoItem) -> Self {
        let mut items = Vec::with_capacity(self.len() + 1);
        items.extend_from_slice(self);
        items.push(item.into_item());
        Self::new(items)
    }

    /// Each item replaced by what `change` makes of it; the same state when that is nothing.
    pub fn map(&self, mut change: impl FnMut(&Item) -> Option<TimelineItem>) -> Self {
        let mut items: Option<Vec<Item>> = None;
        for (at, item) in self.iter().enumerate() {
            if let Some(next) = change(item) {
                items.get_or_insert_with(|| self.0.items.clone())[at] = Arc::new(next);
            }
        }
        items.map_or_else(|| self.clone(), Self::new)
    }
}

impl Default for Timeline {
    fn default() -> Self {
        Self::new(Vec::new())
    }
}

impl Deref for Timeline {
    type Target = [Item];
    fn deref(&self) -> &[Item] {
        &self.0.items
    }
}

impl std::fmt::Debug for Timeline {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_list().entries(self.iter()).finish()
    }
}

impl PartialEq for Timeline {
    fn eq(&self, other: &Self) -> bool {
        self.same(other)
            || (self.len() == other.len()
                && self
                    .iter()
                    .zip(other.iter())
                    .all(|(a, b)| Arc::ptr_eq(a, b) || a == b))
    }
}

impl From<Vec<TimelineItem>> for Timeline {
    fn from(items: Vec<TimelineItem>) -> Self {
        Self::new(items.into_iter().map(Arc::new).collect())
    }
}

impl FromIterator<Item> for Timeline {
    fn from_iter<I: IntoIterator<Item = Item>>(items: I) -> Self {
        Self::new(items.into_iter().collect())
    }
}

impl Serialize for Timeline {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.iter().map(|item| &**item))
    }
}

impl<'de> Deserialize<'de> for Timeline {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        Ok(Self::read(&Vec::<Value>::deserialize(deserializer)?))
    }
}
