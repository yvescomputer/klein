from __future__ import annotations

import json
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

FIXTURES = ROOT / "fixtures" / "golden_serializer.json"


@pytest.fixture(scope="session")
def golden() -> dict:
    return json.loads(FIXTURES.read_text(encoding="utf-8"))


@pytest.fixture(scope="session")
def small_dataset():
    from klein_auto_perm.generate_data import GenConfig, generate_offline, stratified_group_split

    examples = generate_offline(GenConfig(seed=7, per_variant=3, obfuscated_per_variant=2))
    return examples, stratified_group_split(examples, seed=7)


@pytest.fixture(scope="session")
def tiny_tokenizer(tmp_path_factory, small_dataset):
    """Byte-level BPE trained on serialized prompts; stands in for the Qwen tokenizer offline."""
    pytest.importorskip("transformers")
    tokenizers = pytest.importorskip("tokenizers")
    from transformers import PreTrainedTokenizerFast

    from klein_auto_perm.schema import serialize

    examples, _ = small_dataset
    texts = [serialize(e.input) for e in examples[:300]]
    tok = tokenizers.Tokenizer(tokenizers.models.BPE())
    tok.pre_tokenizer = tokenizers.pre_tokenizers.ByteLevel(add_prefix_space=False)
    tok.decoder = tokenizers.decoders.ByteLevel()
    trainer = tokenizers.trainers.BpeTrainer(
        vocab_size=500, special_tokens=["<|endoftext|>"], initial_alphabet=tokenizers.pre_tokenizers.ByteLevel.alphabet()
    )
    tok.train_from_iterator(texts, trainer)
    return PreTrainedTokenizerFast(tokenizer_object=tok, eos_token="<|endoftext|>", pad_token="<|endoftext|>")


@pytest.fixture(scope="session")
def tiny_config(tiny_tokenizer):
    transformers = pytest.importorskip("transformers")
    return transformers.Qwen2Config(
        vocab_size=tiny_tokenizer.vocab_size + 8,
        hidden_size=48,
        intermediate_size=96,
        num_hidden_layers=2,
        num_attention_heads=4,
        num_key_value_heads=2,
        max_position_embeddings=2048,
        tie_word_embeddings=True,
    )


@pytest.fixture(scope="session")
def tiny_checkpoint(tmp_path_factory, tiny_config, tiny_tokenizer):
    torch = pytest.importorskip("torch")
    from klein_auto_perm.model import DualHeadPolicyModel

    torch.manual_seed(0)
    model = DualHeadPolicyModel.from_config(tiny_config, dropout=0.0)
    model.backbone_name = "tiny-qwen2"
    out = tmp_path_factory.mktemp("ckpt")
    model.save_pretrained(out, tokenizer=tiny_tokenizer)
    return out
