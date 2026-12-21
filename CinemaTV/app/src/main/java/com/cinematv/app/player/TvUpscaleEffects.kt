package com.cinematv.app.player

import android.content.Context
import android.opengl.GLES20
import androidx.media3.common.Effect
import androidx.media3.common.util.GlProgram
import androidx.media3.common.util.Size
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BaseGlShaderProgram
import androidx.media3.effect.GlEffect
import androidx.media3.effect.GlShaderProgram

/**
 * Ultra-fast 5-tap Luma-only Contrast-Adaptive Sharpening (CAS) for Android TV:
 * Crisp edges & fine detail with anti-ringing clamp and natural unchanged colors.
 */
@UnstableApi
object TvUpscaleEffects {
    fun createEffects(sharpness: Float = 0.65f): List<Effect> = listOf(
        TvEnhanceSinglePassGlEffect(sharpness),
    )
}

@UnstableApi
private class TvEnhanceSinglePassGlEffect(private val sharpness: Float) : GlEffect {
    override fun toGlShaderProgram(context: Context, useHdr: Boolean): GlShaderProgram {
        return TvEnhanceSinglePassShaderProgram(useHdr, sharpness)
    }

    override fun isNoOp(inputWidth: Int, inputHeight: Int): Boolean = sharpness <= 0.01f
}

@UnstableApi
private class TvEnhanceSinglePassShaderProgram(
    useHdr: Boolean,
    private val sharpness: Float,
) : BaseGlShaderProgram(useHdr, 1) {

    private var glProgram: GlProgram? = null
    private var texelWidth = 1f / 1280f
    private var texelHeight = 1f / 720f

    init {
        glProgram = GlProgram(VERTEX_SHADER, FRAGMENT_SHADER).apply {
            setBufferAttribute(
                "aFramePosition",
                floatArrayOf(
                    -1f, -1f, 0f, 1f,
                    1f, -1f, 0f, 1f,
                    -1f, 1f, 0f, 1f,
                    1f, 1f, 0f, 1f,
                ),
                4,
            )
            setFloatsUniform("uSharpness", floatArrayOf(sharpness))
        }
    }

    override fun configure(inputWidth: Int, inputHeight: Int): Size {
        texelWidth = if (inputWidth > 0) 1f / inputWidth.toFloat() else 1f / 1280f
        texelHeight = if (inputHeight > 0) 1f / inputHeight.toFloat() else 1f / 720f
        return Size(inputWidth, inputHeight)
    }

    override fun drawFrame(inputTexId: Int, presentationTimeUs: Long) {
        val program = glProgram ?: return
        program.use()
        program.setSamplerTexIdUniform("uTexSampler", inputTexId, 0)
        program.setFloatsUniform("uTexelSize", floatArrayOf(texelWidth, texelHeight))
        program.setFloatsUniform("uSharpness", floatArrayOf(sharpness))
        program.bindAttributesAndUniforms()
        GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    }

    override fun release() {
        super.release()
        glProgram?.delete()
        glProgram = null
    }

    companion object {
        private const val VERTEX_SHADER = """
            attribute vec4 aFramePosition;
            varying vec2 vTexSamplingCoord;
            void main() {
                gl_Position = aFramePosition;
                vTexSamplingCoord = aFramePosition.xy * 0.5 + 0.5;
            }
        """

        private const val FRAGMENT_SHADER = """
            precision mediump float;
            uniform sampler2D uTexSampler;
            uniform vec2 uTexelSize;
            uniform float uSharpness;
            varying vec2 vTexSamplingCoord;

            float luma(vec3 c) {
                return dot(c, vec3(0.2126, 0.7152, 0.0722));
            }

            void main() {
                vec4 center = texture2D(uTexSampler, vTexSamplingCoord);
                vec3 n = texture2D(uTexSampler, vTexSamplingCoord + vec2(0.0, -uTexelSize.y)).rgb;
                vec3 s = texture2D(uTexSampler, vTexSamplingCoord + vec2(0.0, uTexelSize.y)).rgb;
                vec3 e = texture2D(uTexSampler, vTexSamplingCoord + vec2(uTexelSize.x, 0.0)).rgb;
                vec3 w = texture2D(uTexSampler, vTexSamplingCoord + vec2(-uTexelSize.x, 0.0)).rgb;

                float lc = luma(center.rgb);
                float ln = luma(n);
                float ls = luma(s);
                float le = luma(e);
                float lw = luma(w);

                float minL = min(lc, min(min(ln, ls), min(le, lw)));
                float maxL = max(lc, max(max(ln, ls), max(le, lw)));
                float avgL = (ln + ls + le + lw) * 0.25;
                float detail = lc - avgL;
                float newL = clamp(lc + detail * (uSharpness * 1.6), minL, maxL);
                float deltaL = newL - lc;

                gl_FragColor = vec4(clamp(center.rgb + vec3(deltaL), 0.0, 1.0), center.a);
            }
        """
    }
}
