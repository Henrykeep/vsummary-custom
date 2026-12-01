"""Offline format checks; never construct a weight-bearing inference session."""

from pathlib import Path
import struct

from backend.video_summary.infrastructure.asr.model_validation import read_json


def validate_faster_whisper(root: Path) -> None:
    for filename in ("config.json", "preprocessor_config.json"):
        path = root / filename
        if path.exists() and not isinstance(read_json(path), dict):
            raise ValueError(f"配置必须是JSON对象：{filename}")
    vocabulary = root / "vocabulary.json"
    if vocabulary.is_file():
        values = read_json(vocabulary)
        if not isinstance(values, list) or not values or any(not isinstance(value, str) for value in values):
            raise ValueError("vocabulary.json必须是非空字符串数组")
    else:
        vocabulary = root / "vocabulary.txt"
        if not vocabulary.is_file() or vocabulary.stat().st_size > 64 * 1024 * 1024 or not vocabulary.read_text(encoding="utf-8").strip():
            raise ValueError("缺少可解析的本地词表")
    if not isinstance(read_json(root / "tokenizer.json"), dict):
        raise ValueError("tokenizer.json必须是JSON对象")
    from tokenizers import Tokenizer
    try:
        tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
        if not tokenizer.encode("离线模型检查").ids:
            raise ValueError("分词器未产生有效输入")
    except Exception as error:
        raise ValueError("本地tokenizer无法加载或编码；不会回退联网下载") from error
    _validate_ctranslate2(root / "model.bin")


def _validate_ctranslate2(path: Path) -> None:
    size = path.stat().st_size
    with path.open("rb") as stream:
        def read(format_code):
            width = struct.calcsize(format_code)
            content = stream.read(width)
            if len(content) != width:
                raise ValueError("CTranslate2模型已截断")
            return struct.unpack(format_code, content)[0]

        def string():
            length = read("<H")
            value = stream.read(length)
            if length == 0 or len(value) != length or value[-1:] != b"\0":
                raise ValueError("CTranslate2字符串字段无效")
            return value[:-1].decode("utf-8")

        version = read("<I")
        if not 1 <= version <= 6 or string() != "WhisperSpec" or not 1 <= read("<I") <= 100:
            raise ValueError("不是支持的CTranslate2 Whisper模型头")
        if version != 6:
            if stream.tell() >= size:
                raise ValueError("CTranslate2模型缺少权重内容")
            return
        count = read("<I")
        if not 1 <= count <= 100000:
            raise ValueError("CTranslate2模型张量数量无效")
        for _ in range(count):
            string()
            dimensions = read("<B")
            if dimensions > 8:
                raise ValueError("CTranslate2模型维度无效")
            for _ in range(dimensions):
                if read("<I") == 0:
                    raise ValueError("CTranslate2模型包含空维度")
            if read("<B") > 5:
                raise ValueError("CTranslate2模型数值类型无效")
            length = read("<I")
            if length == 0 or stream.tell() + length > size:
                raise ValueError("CTranslate2权重文件已截断")
            stream.seek(length, 1)
        aliases = read("<I")
        if aliases > 100000:
            raise ValueError("CTranslate2模型别名数量无效")
        for _ in range(aliases):
            string()
            string()
        if stream.tell() != size:
            raise ValueError("CTranslate2模型包含异常尾部数据")


def validate_whisper_cpp(path: Path) -> None:
    size = path.stat().st_size
    with path.open("rb") as stream:
        header = stream.read(48)
        if len(header) != 48:
            raise ValueError("GGML模型头已截断")
        magic, *parameters = struct.unpack("<12i", header)
        if magic != 0x67676D6C or any(not 0 < value < 1000000 for value in parameters[:10]) or not 0 <= parameters[10] < 1000000:
            raise ValueError("不是支持的whisper.cpp GGML模型头")
        dimensions = stream.read(8)
        if len(dimensions) != 8:
            raise ValueError("GGML模型缺少滤波器")
        mel_count, fft_count = struct.unpack("<2i", dimensions)
        if not 0 < mel_count <= 512 or not 0 < fft_count <= 65536:
            raise ValueError("GGML滤波器维度无效")
        if stream.tell() + mel_count * fft_count * 4 + 4 >= size:
            raise ValueError("GGML滤波器内容已截断")
        stream.seek(mel_count * fft_count * 4, 1)
        token_count = struct.unpack("<i", stream.read(4))[0]
        if not 0 < token_count <= parameters[0]:
            raise ValueError("GGML词表数量无效")
        for _ in range(token_count):
            raw = stream.read(4)
            if len(raw) != 4:
                raise ValueError("GGML词表已截断")
            length = struct.unpack("<I", raw)[0]
            if length > 1024 * 1024 or stream.tell() + length >= size:
                raise ValueError("GGML词表内容已截断")
            stream.seek(length, 1)
        if size - stream.tell() < 16:
            raise ValueError("GGML缺少权重内容")
