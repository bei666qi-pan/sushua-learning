"""Magika stub: MarkItDown is always given MIME/extension by the worker."""


class _Output:
    ct_label = "unknown"
    mime_type = "application/octet-stream"
    score = 0.0
    magic = "unknown"
    label = "unknown"
    is_text = False
    extensions: list[str] = []


class _Prediction:
    output = _Output()


class MagikaResult:
    status = "ok"
    output = _Output()
    prediction = _Prediction()

    @property
    def mime_type(self):
        return self.output.mime_type

    def __getattr__(self, name):
        return getattr(self.output, name, None)


class Magika:
    def __init__(self, *args, **kwargs):
        pass

    def identify_bytes(self, *args, **kwargs):
        return MagikaResult()

    identify_path = identify_bytes
    identify_stream = identify_bytes
    identify_content = identify_bytes
