# Third-party notices: LanguageTool backend image

This product-owned container image is built from upstream LanguageTool 6.8 source at pinned commit `e807fcde6a6506191e1470744d2345da28c26be6`.

- Upstream project: <https://github.com/languagetool-org/languagetool>
- Upstream license: GNU Lesser General Public License 2.1 (`LGPL-2.1`)
- License copy: `/LanguageTool/COPYING.txt` inside this image
- Source revision: <https://github.com/languagetool-org/languagetool/tree/e807fcde6a6506191e1470744d2345da28c26be6>
- Product use: upstream source is not patched, and the product Dockerfile applies explicitly pinned patch-level dependency security overrides for vulnerable transitive libraries; no production dependency on the community `erikvl87/languagetool` image

The image is based on digest-pinned Maven and Eclipse Temurin images. Maven and Java runtime dependencies retrieved during the upstream build remain subject to their respective upstream licenses. The deterministic inventory and vulnerability evidence for this image are maintained in the product build evidence; consult the Language Tools repository before redistributing the image.
