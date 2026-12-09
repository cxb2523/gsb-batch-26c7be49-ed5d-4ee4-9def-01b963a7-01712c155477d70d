import {
	Brush,
	Evaluator,
	ADDITION,
	SUBTRACTION,
} from '../src';
import { BoxGeometry, BufferAttribute } from 'three';

describe( 'Evaluator attribute handling', () => {

	it( 'does not throw when the second brush is missing attributes present on the first.', () => {

		const evaluator = new Evaluator();

		const geoA = new BoxGeometry();
		geoA.setAttribute(
			'color',
			new BufferAttribute( new Float32Array( geoA.attributes.position.count * 3 ), 3 ),
		);

		const geoB = new BoxGeometry();
		geoB.deleteAttribute( 'uv' ); // B has neither uv nor color
		evaluator.attributes = [ 'position', 'normal', 'uv', 'color' ];

		const a = new Brush( geoA );
		const b = new Brush( geoB );
		b.position.set( 0.25, 0.25, 0.25 );
		a.updateMatrixWorld();
		b.updateMatrixWorld();

		let result;
		expect( () => {

			result = evaluator.evaluate( a, b, SUBTRACTION );

		} ).not.toThrow();

		// result layout follows the first brush
		expect( result.geometry.attributes.color ).toBeTruthy();
		expect( result.geometry.attributes.color.itemSize ).toBe( 3 );
		expect( result.geometry.attributes.color.array.constructor ).toBe( Float32Array );
		expect( result.geometry.attributes.uv ).toBeTruthy();
		expect( result.geometry.attributes.uv.itemSize ).toBe( 2 );

		// all produced values must be finite numbers rather than stale or uninitialized data
		const color = result.geometry.attributes.color;
		for ( let i = 0; i < color.array.length; i ++ ) {

			expect( Number.isFinite( color.array[ i ] ) ).toBe( true );

		}

	} );

	it( 'matches the first brush attribute type when operand types differ.', () => {

		const evaluator = new Evaluator();
		evaluator.attributes = [ 'position', 'normal', 'uv' ];

		const geoA = new BoxGeometry();
		geoA.setAttribute(
			'uv',
			new BufferAttribute( new Uint8Array( geoA.attributes.uv.array.length ), 2, true ),
		);
		const geoB = new BoxGeometry();

		const a = new Brush( geoA );
		const b = new Brush( geoB );
		b.position.set( 0.25, 0.25, 0.25 );
		a.updateMatrixWorld();
		b.updateMatrixWorld();

		const result = evaluator.evaluate( a, b, SUBTRACTION );
		expect( result.geometry.attributes.uv.array.constructor ).toBe( Uint8Array );
		expect( result.geometry.attributes.uv.normalized ).toBe( true );
		expect( result.geometry.attributes.uv.itemSize ).toBe( 2 );

	} );

	it( 'handles an itemSize change on the same attribute between requests.', () => {

		const evaluator = new Evaluator();
		evaluator.attributes = [ 'position', 'normal', 'uv', 'custom' ];

		const buildGeo = itemSize => {

			const geometry = new BoxGeometry();
			geometry.setAttribute(
				'custom',
				new BufferAttribute( new Float32Array( geometry.attributes.position.count * itemSize ), itemSize ),
			);
			return geometry;

		};

		const a1 = new Brush( buildGeo( 2 ) );
		const b1 = new Brush( buildGeo( 2 ) );
		b1.position.set( 0.25, 0.25, 0.25 );
		a1.updateMatrixWorld();
		b1.updateMatrixWorld();

		const first = evaluator.evaluate( a1, b1, SUBTRACTION );
		expect( first.geometry.attributes.custom.itemSize ).toBe( 2 );

		const a2 = new Brush( buildGeo( 3 ) );
		const b2 = new Brush( buildGeo( 3 ) );
		b2.position.set( 0.25, 0.25, 0.25 );
		a2.updateMatrixWorld();
		b2.updateMatrixWorld();

		let second;
		expect( () => {

			second = evaluator.evaluate( a2, b2, ADDITION );

		} ).not.toThrow();
		expect( second.geometry.attributes.custom.itemSize ).toBe( 3 );

		// indices must stay in range after the layout change
		const vertexCount = second.geometry.attributes.position.count;
		for ( let i = 0; i < second.geometry.drawRange.count; i ++ ) {

			expect( second.geometry.index.array[ i ] ).toBeLessThan( vertexCount );

		}

	} );

	it( 'keeps working when the attribute list shrinks between requests.', () => {

		const evaluator = new Evaluator();

		const a1 = new Brush( new BoxGeometry() );
		const b1 = new Brush( new BoxGeometry() );
		b1.position.set( 0.5, 0.5, 0.5 );
		a1.updateMatrixWorld();
		b1.updateMatrixWorld();
		evaluator.evaluate( a1, b1, SUBTRACTION );

		const geoA2 = new BoxGeometry();
		geoA2.deleteAttribute( 'uv' );
		const geoB2 = new BoxGeometry();
		geoB2.deleteAttribute( 'uv' );
		const a2 = new Brush( geoA2 );
		const b2 = new Brush( geoB2 );
		b2.position.set( 0.5, 0.5, 0.5 );
		a2.updateMatrixWorld();
		b2.updateMatrixWorld();
		evaluator.attributes = [ 'position', 'normal' ];

		const result = evaluator.evaluate( a2, b2, SUBTRACTION );
		expect( result.geometry.attributes.uv ).toBeFalsy();
		expect( result.geometry.attributes.position ).toBeTruthy();
		expect( result.geometry.attributes.normal ).toBeTruthy();

	} );

} );
