import sysconfig

from pybind11 import get_include as pybind11_get_include
from setuptools import setup, Extension
from setuptools.command.build_ext import build_ext


class BuildExt(build_ext):
    def build_extensions(self):
        flags = ["/O2", "/std:c++14", "/utf-8"] if self.compiler.compiler_type == "msvc" else ["-O3", "-std=c++14"]
        for extension in self.extensions:
            extension.extra_compile_args = flags
        super().build_extensions()

ext_modules = [
    Extension(
        "calibration_bind",
        ["calibration_bind.cpp"],
        include_dirs=[
            pybind11_get_include(),
            sysconfig.get_path("include"),
        ],
        language="c++",
    ),
]

setup(
    name="calibration_bind",
    version="1.1.0",
    ext_modules=ext_modules,
    cmdclass={"build_ext": BuildExt},
    zip_safe=False,
)
